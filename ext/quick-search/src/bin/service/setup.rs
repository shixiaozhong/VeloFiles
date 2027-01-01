//! Elevated setup. Keep the existing SCM registration and a recoverable copy of the old image
//! until the replacement answers on the pipe. Index construction can finish later.
use quick_search::svc_runtime::{
    BUNDLED_SERVICE_VERSION, LEGACY_SERVICE_NAME, PipeRequest, PipeResponse, SERVICE_DISPLAY_NAME,
    SERVICE_NAME, SetupFailure as Failure, installed_service_exe_path, legacy_service_exe_path,
    send_request,
};
use std::fs::{self, File, OpenOptions};
use std::os::windows::{fs::OpenOptionsExt, process::CommandExt};
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::ERROR_SERVICE_DOES_NOT_EXIST;
use windows::Win32::System::Services::{
    CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatus, SC_MANAGER_CONNECT,
    SERVICE_QUERY_STATUS, SERVICE_RUNNING, SERVICE_STATUS, SERVICE_STATUS_CURRENT_STATE,
    SERVICE_STOP_PENDING, SERVICE_STOPPED,
};
use windows::core::PCWSTR;

type Result<T = ()> = std::result::Result<T, Failure>;

fn sc(args: &[&str]) -> bool {
    Command::new("sc.exe")
        .args(args)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .status()
        .is_ok_and(|s| s.success())
}

fn state() -> Result<Option<SERVICE_STATUS_CURRENT_STATE>> {
    unsafe {
        let manager =
            OpenSCManagerW(None, None, SC_MANAGER_CONNECT).map_err(|_| Failure::Register)?;
        let name: Vec<_> = SERVICE_NAME.encode_utf16().chain([0]).collect();
        let service = OpenServiceW(manager, PCWSTR(name.as_ptr()), SERVICE_QUERY_STATUS);
        let _ = CloseServiceHandle(manager);
        let service = match service {
            Err(e) if e.code() == ERROR_SERVICE_DOES_NOT_EXIST.to_hresult() => return Ok(None),
            other => other.map_err(|_| Failure::Register)?,
        };
        let mut status = SERVICE_STATUS::default();
        let result = QueryServiceStatus(service, &mut status);
        let _ = CloseServiceHandle(service);
        result.map_err(|_| Failure::Register)?;
        Ok(Some(status.dwCurrentState))
    }
}

fn wait_until(mut ready: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if ready() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

fn stop() -> Result {
    match state()? {
        None | Some(SERVICE_STOPPED) => return Ok(()),
        Some(SERVICE_STOP_PENDING) => {}
        _ => {
            sc(&["stop", SERVICE_NAME]);
        }
    }
    if wait_until(|| matches!(state(), Ok(None | Some(SERVICE_STOPPED)))) {
        Ok(())
    } else {
        Err(Failure::Stop)
    }
}

fn remove_registration() -> Result {
    if state()?.is_some()
        && (!sc(&["delete", SERVICE_NAME]) || !wait_until(|| matches!(state(), Ok(None))))
    {
        return Err(Failure::Uninstall);
    }
    Ok(())
}

fn register(target: &Path) -> Result {
    let path = format!("\"{}\"", target.display());
    if !sc(&[
        "create",
        SERVICE_NAME,
        "binPath=",
        &path,
        "start=",
        "auto",
        "DisplayName=",
        SERVICE_DISPLAY_NAME,
    ]) {
        return Err(Failure::Register);
    }
    sc(&[
        "description",
        SERVICE_NAME,
        "Maintains a real-time NTFS MFT/USN file index for VeloFiles Quick Search.",
    ]);
    sc(&[
        "failure",
        SERVICE_NAME,
        "reset=",
        "86400",
        "actions=",
        "restart/5000/restart/15000/\"\"/0",
    ]);
    Ok(())
}

fn start(expected: Option<&str>) -> Result {
    if !sc(&["start", SERVICE_NAME]) {
        return Err(Failure::Start);
    }
    if wait_until(|| {
        matches!(state(), Ok(Some(SERVICE_RUNNING)))
            && matches!(send_request(&PipeRequest::Status{folder_sizes:false}),
                Ok(PipeResponse::Status { service_version, .. })
                    if expected.is_none() || service_version.as_deref() == expected)
    }) {
        Ok(())
    } else {
        Err(Failure::Start)
    }
}

fn remove_file(path: &Path) -> Result {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        _ => Err(Failure::Uninstall),
    }
}

fn cleanup_legacy_service() {
    sc(&["stop", LEGACY_SERVICE_NAME]);
    sc(&["delete", LEGACY_SERVICE_NAME]);
    let legacy = legacy_service_exe_path();
    let _ = remove_file(&legacy);
    if let Some(parent) = legacy.parent() {
        let _ = fs::remove_dir(parent);
    }
}

pub fn run(install: bool) -> Result {
    let target = installed_service_exe_path();
    fs::create_dir_all(target.parent().ok_or(Failure::Stage)?).map_err(|_| Failure::Stage)?;
    // Also serialize separate portable copies of VeloFiles on the same machine.
    let _lock = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .custom_flags(windows::Win32::Storage::FileSystem::FILE_FLAG_DELETE_ON_CLOSE.0)
        .open(target.with_extension("setup.lock"))
        .map_err(|e| match e.raw_os_error() {
            Some(32) => Failure::Busy, // ERROR_SHARING_VIOLATION
            _ => Failure::Stage,
        })?;
    let staged = target.with_extension("new");
    remove_file(&staged)?;
    if install {
        let source = std::env::current_exe().map_err(|_| Failure::Stage)?;
        let result = install_image(&source, &target, &mut WindowsService);
        let _ = remove_file(&staged);
        result?;
    } else {
        stop()?;
        remove_registration()?;
        if !wait_until(|| remove_file(&target).is_ok()) {
            return Err(Failure::Uninstall);
        }
        remove_file(&target.with_extension("previous"))?;
    }
    cleanup_legacy_service();
    Ok(())
}

trait Service {
    fn state(&self) -> Result<Option<SERVICE_STATUS_CURRENT_STATE>>;
    fn stop(&mut self) -> Result;
    fn register(&mut self, target: &Path) -> Result;
    fn start(&mut self, expected: Option<&str>) -> Result;
    fn remove(&mut self) -> Result;
}

struct WindowsService;

impl Service for WindowsService {
    fn state(&self) -> Result<Option<SERVICE_STATUS_CURRENT_STATE>> {
        state()
    }
    fn stop(&mut self) -> Result {
        stop()
    }
    fn register(&mut self, target: &Path) -> Result {
        register(target)
    }
    fn start(&mut self, expected: Option<&str>) -> Result {
        start(expected)
    }
    fn remove(&mut self) -> Result {
        remove_registration()
    }
}

fn install_image(source: &Path, target: &Path, service: &mut impl Service) -> Result {
    let staged = target.with_extension("new");
    let previous = target.with_extension("previous");
    // Fail before interrupting a working service on disk-full or copy errors.
    let copy = |src: &Path, dst: &Path| -> std::io::Result<()> {
        let mut out = File::create_new(dst)?;
        std::io::copy(&mut File::open(src)?, &mut out)?;
        out.sync_all()
    };
    copy(source, &staged).map_err(|_| Failure::Stage)?;
    let initial = service.state()?;
    let restart = matches!(initial, Some(s) if s != SERVICE_STOPPED && s != SERVICE_STOP_PENDING);
    let had_image = target.is_file();
    if had_image {
        remove_file(&previous).map_err(|_| Failure::Stage)?;
        copy(target, &previous).map_err(|_| Failure::Stage)?;
    }
    service.stop()?;
    let mut replaced = false;
    let mut created = false;
    let result = (|| {
        // Same-directory rename keeps the installed path valid even during replacement.
        if !wait_until(|| fs::rename(&staged, target).is_ok()) {
            return Err(Failure::Replace);
        }
        replaced = true;
        if initial.is_none() {
            service.register(target)?;
            created = true;
        }
        service.start(Some(BUNDLED_SERVICE_VERSION))
    })();
    if let Err(reason) = result {
        let rollback = (|| -> Result {
            if replaced {
                service.stop()?;
                if created {
                    service.remove()?;
                }
                if had_image {
                    if !wait_until(|| fs::rename(&previous, target).is_ok()) {
                        return Err(Failure::Rollback);
                    }
                } else {
                    remove_file(target)?;
                }
            }
            if restart {
                service.start(None)?;
            }
            Ok(())
        })();
        if rollback.is_err() {
            return Err(Failure::Rollback);
        }
        return Err(if replaced && had_image && initial.is_some() {
            Failure::Restored
        } else {
            reason
        });
    }
    let _ = remove_file(&previous);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct FakeService {
        initial: Option<SERVICE_STATUS_CURRENT_STATE>,
        fail_new: bool,
        fail_restore: bool,
        calls: Vec<&'static str>,
    }

    impl Service for FakeService {
        fn state(&self) -> Result<Option<SERVICE_STATUS_CURRENT_STATE>> {
            Ok(self.initial)
        }
        fn stop(&mut self) -> Result {
            self.calls.push("stop");
            Ok(())
        }
        fn register(&mut self, _: &Path) -> Result {
            self.calls.push("register");
            Ok(())
        }
        fn start(&mut self, expected: Option<&str>) -> Result {
            let fail = if let Some(version) = expected {
                assert_eq!(version, BUNDLED_SERVICE_VERSION);
                self.calls.push("start");
                self.fail_new
            } else {
                self.calls.push("restart old");
                self.fail_restore
            };
            if fail { Err(Failure::Start) } else { Ok(()) }
        }
        fn remove(&mut self) -> Result {
            self.calls.push("delete");
            Ok(())
        }
    }

    fn with_images(name: &str, service: &mut FakeService, expected: Result, image: Option<&[u8]>) {
        let dir =
            std::env::temp_dir().join(format!("velofiles-setup-{}-{name}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let target = dir.join("index.exe");
        let source = dir.join("bundle.exe");
        fs::write(&source, b"new").unwrap();
        if service.initial.is_some() {
            fs::write(&target, b"old").unwrap();
        }
        assert_eq!(install_image(&source, &target, service), expected);
        assert_eq!(fs::read(&target).ok().as_deref(), image);
        assert!(!target.with_extension("previous").exists());
        assert!(!target.with_extension("new").exists());
        fs::remove_file(source).unwrap();
        if image.is_some() {
            fs::remove_file(target).unwrap();
        }
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn upgrade_keeps_registration_and_commits_verified_image() {
        let mut svc = FakeService {
            initial: Some(SERVICE_RUNNING),
            ..Default::default()
        };
        with_images("upgrade", &mut svc, Ok(()), Some(b"new"));
        assert_eq!(svc.calls, ["stop", "start"]);
    }

    #[test]
    fn failed_upgrade_restores_image_and_running_state() {
        let mut svc = FakeService {
            initial: Some(SERVICE_RUNNING),
            fail_new: true,
            ..Default::default()
        };
        with_images("restore", &mut svc, Err(Failure::Restored), Some(b"old"));
        assert_eq!(svc.calls, ["stop", "start", "stop", "restart old"]);
        svc.fail_restore = true;
        with_images("restart", &mut svc, Err(Failure::Rollback), Some(b"old"));
    }

    #[test]
    fn rollback_leaves_previously_stopped_service_stopped() {
        let mut svc = FakeService {
            initial: Some(SERVICE_STOPPED),
            fail_new: true,
            ..Default::default()
        };
        with_images("stopped", &mut svc, Err(Failure::Restored), Some(b"old"));
        assert_eq!(svc.calls, ["stop", "start", "stop"]);
    }

    #[test]
    fn failed_first_start_removes_new_registration_and_image() {
        let mut svc = FakeService {
            fail_new: true,
            ..Default::default()
        };
        with_images("initial", &mut svc, Err(Failure::Start), None);
        assert_eq!(svc.calls, ["stop", "register", "start", "stop", "delete"]);
    }
}
