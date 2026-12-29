//! Windows single-process AppContainers for actions, workers and services. No fallback to the user's token.
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsHandle, AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::ptr::{null, null_mut};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::Security::{Authorization::*, Isolation::*, *};
use windows_sys::Win32::Storage::FileSystem::{FILE_GENERIC_EXECUTE, FILE_GENERIC_READ};
use windows_sys::Win32::System::{
    JobObjects::{AssignProcessToJobObject, TerminateJobObject},
    Threading::*,
};

struct Profile(Vec<u16>, PSID);
impl Drop for Profile {
    fn drop(&mut self) {
        // SAFETY: the SID was allocated by CreateAppContainerProfile.
        unsafe {
            FreeSid(self.1);
            DeleteAppContainerProfile(self.0.as_ptr());
        }
    }
}

struct Attributes(LPPROC_THREAD_ATTRIBUTE_LIST);
impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.0) };
    }
}

// The broker can duplicate specific handles into a live child but cannot keep
// its job alive. Dropping Session always tears down the sandbox.
#[derive(Clone)]
pub struct Target(Arc<OwnedHandle>);

impl Target {
    pub fn running(&self) -> bool {
        unsafe { WaitForSingleObject(self.0.as_raw_handle(), 0) == WAIT_TIMEOUT }
    }
    pub fn transfer(&self, file: &File) -> io::Result<usize> {
        let mut remote = null_mut();
        // SAFETY: both handles are owned and valid for the entire call.
        check(unsafe {
            DuplicateHandle(
                GetCurrentProcess(),
                file.as_raw_handle(),
                self.0.as_raw_handle(),
                &mut remote,
                0,
                0,
                DUPLICATE_SAME_ACCESS,
            )
        })?;
        Ok(remote as usize)
    }
}

pub struct Session {
    pub pid: u32,
    pub target: Target,
    pub stdin: Option<io::PipeWriter>,
    pub stdout: Option<io::PipeReader>,
    pub broker: Option<(io::PipeReader, io::PipeWriter)>,
    _job: Arc<OwnedHandle>,
    _profile: Profile,
    _stage: tempfile::TempDir,
}

// SAFETY: the uniquely owned SID is immutable and FreeSid is thread independent.
unsafe impl Send for Profile {}

impl Drop for Session {
    fn drop(&mut self) {
        crate::monitor::detach(self.pid);
        // Release the loaded image before deleting the profile and temporary copy.
        unsafe {
            let h = self.target.0.as_raw_handle();
            if WaitForSingleObject(h, 0) == WAIT_TIMEOUT {
                TerminateProcess(h, 1);
                WaitForSingleObject(h, 500);
            }
        }
    }
}

impl Session {
    pub fn running(&self) -> bool {
        self.target.running()
    }
    /// Immediately stops the worker job, closes host pipes and detaches monitoring
    /// without blocking on process exit wait or profile cleanup.
    pub fn begin_terminate(&mut self) {
        crate::monitor::detach(self.pid);
        self.stdin.take();
        self.stdout.take();
        self.broker.take();
        // SAFETY: `_job` owns a valid Windows Job Object handle until `Session` drops.
        unsafe {
            TerminateJobObject(self._job.as_raw_handle(), 1);
        }
    }
    pub fn start(id: &str, exe: &Path, framed: bool) -> Result<Self, String> {
        let mode = if framed { crate::protocol::FLAG } else { "" };
        spawn(id, exe, mode, !framed, &[])
            .map(|(s, _)| s)
            .map_err(|e| format!("AppContainer: {e}"))
    }
}

fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn status(code: u32) -> io::Result<()> {
    if code == 0 {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(code as i32))
    }
}

fn grant_execute(path: &[u16], sid: PSID) -> io::Result<()> {
    // Only the private copy of the worker receives this transient read/execute ACE.
    let access = EXPLICIT_ACCESS_W {
        grfAccessPermissions: FILE_GENERIC_READ | FILE_GENERIC_EXECUTE,
        grfAccessMode: GRANT_ACCESS,
        Trustee: TRUSTEE_W {
            TrusteeForm: TRUSTEE_IS_SID,
            ptstrName: sid.cast(),
            ..Default::default()
        },
        ..Default::default()
    };
    let mut descriptor = null_mut();
    let mut old = null_mut();
    let mut acl = null_mut();
    // SAFETY: path is nul terminated, the descriptor owns old until LocalFree.
    unsafe {
        status(GetNamedSecurityInfoW(
            path.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            &mut old,
            null_mut(),
            &mut descriptor,
        ))?;
        let result = status(SetEntriesInAclW(1, &access, old, &mut acl));
        LocalFree(descriptor);
        result?;
        let result = status(SetNamedSecurityInfoW(
            path.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            acl,
            null(),
        ));
        LocalFree(acl.cast());
        result
    }
}

pub fn run_selected(
    id: &str,
    exe: &Path,
    files: Vec<File>,
    timeout: Duration,
    encode: impl FnOnce(&[usize]) -> Vec<u8>,
) -> Result<Vec<u8>, String> {
    let _permit = crate::Permit::acquire()?;
    crate::monitor::measure(id, false, || {
        launch(id, exe, files, timeout, encode).map_err(|err| {
            if err.kind() == io::ErrorKind::TimedOut {
                format!("Plugin timed out after {} ms", timeout.as_millis())
            } else {
                format!("AppContainer: {err}")
            }
        })
    })
}

fn launch(
    id: &str,
    exe: &Path,
    files: Vec<File>,
    timeout: Duration,
    encode: impl FnOnce(&[usize]) -> Vec<u8>,
) -> io::Result<Vec<u8>> {
    let deadline = Instant::now() + timeout;
    let (mut session, selected) = spawn(id, exe, "--selected-files-v1", false, &files)?;
    let mut writer = session.stdin.take().unwrap();
    let reader = session.stdout.take().unwrap();
    let request = encode(&selected);
    let process = session.target.0.as_raw_handle();
    let (tx, rx) = mpsc::channel();
    std::thread::Builder::new().spawn(move || {
        let result = (|| {
            writer.write_all(&request)?;
            drop(writer);
            let mut bytes = Vec::new();
            const CAP: usize = 4 * 1024 * 1024;
            reader.take(CAP as u64 + 1).read_to_end(&mut bytes)?;
            if bytes.len() > CAP {
                return Err(io::Error::other("Output limit exceeded"));
            }
            Ok(bytes)
        })();
        let _ = tx.send(result);
    })?;
    let remaining = || deadline.saturating_duration_since(Instant::now());
    let bytes = rx.recv_timeout(remaining()).map_err(|err| match err {
        mpsc::RecvTimeoutError::Timeout => io::Error::from(io::ErrorKind::TimedOut),
        mpsc::RecvTimeoutError::Disconnected => io::Error::from(io::ErrorKind::BrokenPipe),
    })??;
    let mut code = 0;
    match unsafe { WaitForSingleObject(process, remaining().as_millis() as u32) } {
        WAIT_OBJECT_0 => check(unsafe { GetExitCodeProcess(process, &mut code) })?,
        WAIT_TIMEOUT => return Err(io::ErrorKind::TimedOut.into()),
        _ => return Err(io::Error::last_os_error()),
    }
    if code != 0 {
        return Err(io::Error::other(format!("Worker exit {code}")));
    }
    Ok(bytes)
}

fn spawn(
    id: &str,
    exe: &Path,
    mode: &str,
    broker: bool,
    files: &[File],
) -> io::Result<(Session, Vec<usize>)> {
    if crate::monitor::is_disabled(id) {
        return Err(io::Error::other("Plugin is disabled"));
    }
    let stage = tempfile::Builder::new()
        .prefix("VeloFiles.Plugin.")
        .rand_bytes(16)
        .tempdir()?;
    let name: Vec<u16> = stage
        .path()
        .file_name()
        .unwrap()
        .encode_wide()
        .chain([0])
        .collect();
    let mut sid = null_mut();
    // A separate profile per invocation also prevents state sharing between plugins.
    let hr = unsafe {
        CreateAppContainerProfile(
            name.as_ptr(),
            name.as_ptr(),
            name.as_ptr(),
            null(),
            0,
            &mut sid,
        )
    };
    if hr < 0 {
        return Err(io::Error::other(format!("cannot create profile ({hr:#x})")));
    }
    let profile = Profile(name, sid);
    let path = stage.path().join("worker.exe");
    io::copy(&mut File::open(exe)?, &mut File::create_new(&path)?)?;
    let exe_path: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    grant_execute(&exe_path, profile.1)?;
    let job = Arc::new(crate::windows::create_job(1)?);
    let (stdin, writer) = io::pipe()?;
    let (reader, stdout) = io::pipe()?;
    let stderr = std::fs::OpenOptions::new().write(true).open("NUL")?;
    let mut handles = vec![
        stdin.as_raw_handle(),
        stdout.as_raw_handle(),
        stderr.as_raw_handle(),
    ];
    let bridge = if broker {
        let (rx, client_out) = io::pipe()?;
        let (client_in, tx) = io::pipe()?;
        handles.extend([client_in.as_raw_handle(), client_out.as_raw_handle()]);
        Some((rx, tx, client_in, client_out))
    } else {
        None
    };
    let caps = SECURITY_CAPABILITIES {
        AppContainerSid: profile.1,
        ..Default::default()
    };
    let mut size = 0;
    unsafe { InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut size) };
    if size == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut storage = vec![0usize; size.div_ceil(size_of::<usize>())];
    let ptr = storage.as_mut_ptr().cast();
    let mut info = PROCESS_INFORMATION::default();
    let mut startup = STARTUPINFOEXW::default();
    startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = handles[0];
    startup.StartupInfo.hStdOutput = handles[1];
    startup.StartupInfo.hStdError = handles[2];
    startup.lpAttributeList = ptr;
    // Windows rewrites the profile/temp variables for an AppContainer. Supply
    // only these system paths and never forward the host's credentials or tokens.
    // CREATE_UNICODE_ENVIRONMENT expects names sorted case-insensitively.
    let mut env_pairs: Vec<(String, std::ffi::OsString)> = Vec::new();
    for key in [
        "APPDATA",
        "LOCALAPPDATA",
        "SystemDrive",
        "SystemRoot",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "windir",
    ] {
        if let Some(value) = std::env::var_os(key) {
            env_pairs.push((key.to_owned(), value));
        }
    }
    if broker {
        env_pairs.push((
            "VELOFILES_BROKER".to_owned(),
            std::ffi::OsString::from(format!("{},{}", handles[3] as usize, handles[4] as usize)),
        ));
    }
    env_pairs.sort_by_key(|a| a.0.to_ascii_uppercase());
    let mut environment = Vec::new();
    for (key, value) in env_pairs {
        environment.extend(
            key.encode_utf16()
                .chain([61])
                .chain(value.encode_wide())
                .chain([0]),
        );
    }
    environment.push(0);
    let cwd: Vec<u16> = stage.path().as_os_str().encode_wide().chain([0]).collect();
    let mut command: Vec<u16> = format!("worker.exe {mode}")
        .encode_utf16()
        .chain([0])
        .collect();
    // SAFETY: the aligned attribute buffer, SECURITY_CAPABILITIES and the explicit
    // handle list all outlive CreateProcessW. No other host handles are inherited.
    unsafe {
        check(InitializeProcThreadAttributeList(ptr, 2, 0, &mut size))?;
        let _attributes = Attributes(ptr);
        check(UpdateProcThreadAttribute(
            ptr,
            0,
            PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES as usize,
            (&raw const caps).cast(),
            size_of_val(&caps),
            null_mut(),
            null(),
        ))?;
        for &handle in &handles {
            check(SetHandleInformation(
                handle,
                HANDLE_FLAG_INHERIT,
                HANDLE_FLAG_INHERIT,
            ))?;
        }
        check(UpdateProcThreadAttribute(
            ptr,
            0,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
            handles.as_ptr().cast(),
            size_of_val(handles.as_slice()),
            null_mut(),
            null(),
        ))?;
        check(CreateProcessW(
            exe_path.as_ptr(),
            command.as_mut_ptr(),
            null(),
            null(),
            1,
            EXTENDED_STARTUPINFO_PRESENT
                | CREATE_UNICODE_ENVIRONMENT
                | CREATE_NO_WINDOW
                | CREATE_SUSPENDED,
            environment.as_ptr().cast(),
            cwd.as_ptr(),
            &startup.StartupInfo,
            &mut info,
        ))
        .map_err(|e| io::Error::other(format!("CreateProcessW: {e}")))?;
    }
    drop((stdin, stdout, stderr));
    let broker_pipes = bridge.map(|(reader, writer, client_in, client_out)| {
        drop((client_in, client_out));
        (reader, writer)
    });
    // SAFETY: CreateProcessW transferred two unique handles. Before job assignment
    // any failure must explicitly kill the suspended child.
    let process = unsafe { OwnedHandle::from_raw_handle(info.hProcess) };
    let thread = unsafe { OwnedHandle::from_raw_handle(info.hThread) };
    if let Err(e) = check(unsafe { AssignProcessToJobObject(job.as_raw_handle(), info.hProcess) }) {
        unsafe {
            TerminateProcess(info.hProcess, 1);
            WaitForSingleObject(info.hProcess, 500);
        }
        return Err(e);
    }
    if let Err(e) = crate::monitor::register(
        id,
        info.dwProcessId,
        crate::windows::Sampler::from_handles(&job, process.as_handle()),
    ) {
        unsafe {
            TerminateProcess(process.as_raw_handle(), 1);
            WaitForSingleObject(process.as_raw_handle(), 500);
        }
        return Err(e);
    }
    let target = Target(Arc::new(process));
    let session = Session {
        pid: info.dwProcessId,
        target,
        stdin: Some(writer),
        stdout: Some(reader),
        broker: broker_pipes,
        _job: job,
        _profile: profile,
        _stage: stage,
    };
    let selected = files
        .iter()
        .map(|file| session.target.transfer(file))
        .collect::<io::Result<_>>()?;
    if unsafe { ResumeThread(thread.as_raw_handle()) } == u32::MAX {
        return Err(io::Error::last_os_error());
    }
    Ok((session, selected))
}
