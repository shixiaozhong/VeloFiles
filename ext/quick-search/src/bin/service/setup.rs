//! Elevated setup. Keep the existing SCM registration and a recoverable copy of the old image
//! until the replacement answers on the pipe. Index construction can finish later.
use quick_search::svc_runtime::{
    BUNDLED_SERVICE_BUILD, BUNDLED_SERVICE_VERSION, LEGACY_SERVICE_NAME, PipeRequest, PipeResponse,
    SERVICE_DISPLAY_NAME, SERVICE_NAME, SERVICE_RELEASE, SetupFailure as Failure,
    compare_service_release, installed_service_exe_path, legacy_service_exe_path, owns_service,
    send_request,
};
use std::fs::{self, File, OpenOptions};
use std::os::windows::{
    ffi::OsStrExt,
    fs::{MetadataExt, OpenOptionsExt},
    process::CommandExt,
};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{
    CloseHandle, ERROR_ALREADY_EXISTS, ERROR_SERVICE_DOES_NOT_EXIST, FALSE, HANDLE, HLOCAL,
    LocalFree,
};
use windows::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1, SE_FILE_OBJECT,
    SetNamedSecurityInfoW,
};
use windows::Win32::Security::{
    ACL, AdjustTokenPrivileges, DACL_SECURITY_INFORMATION, GetSecurityDescriptorDacl,
    GetSecurityDescriptorOwner, LUID_AND_ATTRIBUTES, LookupPrivilegeValueW,
    OWNER_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
    SE_PRIVILEGE_ENABLED, SE_RESTORE_NAME, SE_TAKE_OWNERSHIP_NAME, SECURITY_ATTRIBUTES,
    TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
};
use windows::Win32::Storage::FileSystem::{CreateDirectoryW, FILE_ATTRIBUTE_REPARSE_POINT};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::Services::{
    CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatus, SC_MANAGER_CONNECT,
    SERVICE_QUERY_STATUS, SERVICE_RUNNING, SERVICE_STATUS, SERVICE_STATUS_CURRENT_STATE,
    SERVICE_STOP_PENDING, SERVICE_STOPPED,
};
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
use windows::Win32::UI::Shell::{FOLDERID_System, KF_FLAG_DEFAULT, SHGetKnownFolderPath};
use windows::core::{PCWSTR, PWSTR};

type Result<T = ()> = std::result::Result<T, Failure>;

/// Owner = BUILTIN\Administrators; protected DACL blocks inherited Users:(WD,AD)
/// from %ProgramData% while keeping read/execute access for non-elevated UI checks.
const SERVICE_DIR_SDDL: &str = "O:BAD:P(A;OICI;GA;;;SY)(A;OICI;GA;;;BA)(A;OICI;GRGX;;;AU)";

fn to_wide_path(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

fn system_sc_exe() -> Option<PathBuf> {
    let raw = unsafe { SHGetKnownFolderPath(&FOLDERID_System, KF_FLAG_DEFAULT, None) }.ok()?;
    let dir = unsafe { raw.to_string() }.ok();
    unsafe { CoTaskMemFree(Some(raw.0.cast())) };
    let path = PathBuf::from(dir?).join("sc.exe");
    (path.is_absolute() && path.is_file()).then_some(path)
}

fn sc(args: &[&str]) -> bool {
    let Some(exe) = system_sc_exe() else {
        return false;
    };
    Command::new(exe)
        .args(args)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .status()
        .is_ok_and(|s| s.success())
}

struct OwnedSd(PSECURITY_DESCRIPTOR);
impl Drop for OwnedSd {
    fn drop(&mut self) {
        if !self.0.0.is_null() {
            unsafe {
                let _ = LocalFree(HLOCAL(self.0.0));
            }
        }
    }
}

fn parse_sddl(sddl: &str) -> Result<OwnedSd> {
    let wide: Vec<u16> = sddl.encode_utf16().chain([0]).collect();
    let mut sd = PSECURITY_DESCRIPTOR::default();
    unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            PCWSTR(wide.as_ptr()),
            SDDL_REVISION_1,
            &mut sd,
            None,
        )
    }
    .map_err(|_| Failure::Stage)?;
    if sd.0.is_null() {
        return Err(Failure::Stage);
    }
    Ok(OwnedSd(sd))
}

fn enable_privilege(name: PCWSTR) {
    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
            &mut token,
        )
        .is_err()
        {
            return;
        }
        let mut luid = Default::default();
        if LookupPrivilegeValueW(PCWSTR::null(), name, &mut luid).is_ok() {
            let tp = TOKEN_PRIVILEGES {
                PrivilegeCount: 1,
                Privileges: [LUID_AND_ATTRIBUTES {
                    Luid: luid,
                    Attributes: SE_PRIVILEGE_ENABLED,
                }],
            };
            let _ = AdjustTokenPrivileges(token, false, Some(&tp), 0, None, None);
        }
        let _ = CloseHandle(token);
    }
}

fn apply_service_security(path: &Path, sddl: &str, set_owner: bool) -> Result {
    if set_owner {
        enable_privilege(SE_TAKE_OWNERSHIP_NAME);
        enable_privilege(SE_RESTORE_NAME);
    }
    let sd = parse_sddl(sddl)?;
    let mut owner = PSID::default();
    let mut owner_defaulted = FALSE;
    if set_owner {
        unsafe { GetSecurityDescriptorOwner(sd.0, &mut owner, &mut owner_defaulted) }
            .map_err(|_| Failure::Stage)?;
        if owner.0.is_null() {
            return Err(Failure::Stage);
        }
    }
    let mut dacl_present = FALSE;
    let mut dacl: *mut ACL = std::ptr::null_mut();
    let mut dacl_defaulted = FALSE;
    unsafe { GetSecurityDescriptorDacl(sd.0, &mut dacl_present, &mut dacl, &mut dacl_defaulted) }
        .map_err(|_| Failure::Stage)?;
    if !dacl_present.as_bool() || dacl.is_null() {
        return Err(Failure::Stage);
    }
    let mut wide = to_wide_path(path);
    let mut info = DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION;
    let owner_sid = if set_owner {
        info |= OWNER_SECURITY_INFORMATION;
        owner
    } else {
        PSID::default()
    };
    let err = unsafe {
        SetNamedSecurityInfoW(
            PWSTR(wide.as_mut_ptr()),
            SE_FILE_OBJECT,
            info,
            owner_sid,
            PSID::default(),
            Some(dacl),
            None,
        )
    };
    if err.0 != 0 {
        return Err(Failure::Stage);
    }
    Ok(())
}

fn reject_reparse_point(path: &Path) -> Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
                return Err(Failure::Stage);
            }
            Ok(Some(meta))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(Failure::Stage),
    }
}

fn ensure_secure_service_dir(dir: &Path, target: &Path) -> Result {
    let sd = parse_sddl(SERVICE_DIR_SDDL)?;
    let sa = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: sd.0.0,
        bInheritHandle: FALSE,
    };
    let wide = to_wide_path(dir);
    if let Err(err) = unsafe { CreateDirectoryW(PCWSTR(wide.as_ptr()), Some(&sa)) }
        && err.code() != ERROR_ALREADY_EXISTS.to_hresult()
    {
        return Err(Failure::Stage);
    }
    let Some(meta) = reject_reparse_point(dir)? else {
        return Err(Failure::Stage);
    };
    if !meta.is_dir() {
        return Err(Failure::Stage);
    }
    apply_service_security(dir, SERVICE_DIR_SDDL, true)?;

    // Reject reparse points and reclaim ownership/ACLs on any pre-existing direct children.
    let entries = fs::read_dir(dir).map_err(|_| Failure::Stage)?;
    for entry in entries {
        let entry = entry.map_err(|_| Failure::Stage)?;
        let path = entry.path();
        let Some(child_meta) = reject_reparse_point(&path)? else {
            continue;
        };
        apply_service_security(&path, SERVICE_DIR_SDDL, true)?;
        let is_managed = [
            target.to_path_buf(),
            target.with_extension("setup.lock"),
            target.with_extension("new"),
            target.with_extension("previous"),
            target.with_extension("release"),
            target.with_extension("owner"),
        ]
        .iter()
        .any(|p| {
            p.file_name()
                .is_some_and(|n| n.eq_ignore_ascii_case(entry.file_name()))
        });
        if is_managed && child_meta.is_dir() {
            // Clear an empty squatted directory for scratch/lock names; otherwise fail closed.
            let removable = [
                target.with_extension("setup.lock"),
                target.with_extension("new"),
                target.with_extension("previous"),
            ]
            .iter()
            .any(|p| {
                p.file_name()
                    .is_some_and(|n| n.eq_ignore_ascii_case(entry.file_name()))
            });
            if !removable || fs::remove_dir(&path).is_err() {
                return Err(Failure::Stage);
            }
        }
    }
    Ok(())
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

fn health(expected: Option<&str>) -> std::result::Result<PipeResponse, String> {
    let r = send_request(&PipeRequest::Ping);
    if expected.is_none() && !matches!(r, Ok(PipeResponse::Status { .. })) {
        return send_request(&PipeRequest::Status {
            folder_sizes: false,
        });
    }
    r
}

fn start(expected: Option<&str>) -> Result {
    if !sc(&["start", SERVICE_NAME]) {
        return Err(Failure::Start);
    }
    if wait_until(|| {
        matches!(state(), Ok(Some(SERVICE_RUNNING)))
            && matches!(health(expected),
                Ok(PipeResponse::Status { service_version, service_build, filtered_search, .. })
                    if expected.is_none() || (filtered_search && service_version.as_deref() == expected && service_build == Some(BUNDLED_SERVICE_BUILD)))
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

fn newer_service() -> bool {
    matches!(send_request(&PipeRequest::Ping), Ok(PipeResponse::Status {
        service_version: Some(version), service_build, ..
    }) if compare_service_release(&version, service_build).is_some_and(|o| o.is_lt()))
}

// A stopped service has no pipe. Preserve the verified release with its
// image so repair cannot silently replace a newer build with an older one.
fn previous_release(target: &Path) -> Result<Option<String>> {
    if !target.is_file() {
        return Ok(None);
    }
    let release = match fs::read_to_string(target.with_extension("release")) {
        Ok(value) => value,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        _ => return Err(Failure::Stage),
    };
    let (version, build) = release.split_once('/').ok_or(Failure::Stage)?;
    let build = build.parse().map_err(|_| Failure::Stage)?;
    if compare_service_release(version, Some(build)).is_none_or(|o| o.is_lt()) {
        return Err(Failure::Stage);
    }
    Ok(Some(release))
}

pub fn run(action: &str) -> Result {
    let install = matches!(
        action,
        "--install" | "--install-managed" | "--update-managed"
    );
    let managed = action.ends_with("-managed");
    let target = installed_service_exe_path();
    let dir = target.parent().ok_or(Failure::Stage)?;
    ensure_secure_service_dir(dir, &target)?;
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
    let source = std::env::current_exe().map_err(|_| Failure::Stage)?;
    // The owner may have changed while the UAC prompt was open. An explicit
    // install may take over, but automatic updates and removal may not.
    if managed && action != "--install-managed" && !owns_service(&target, &source) {
        return Ok(());
    }
    let staged = target.with_extension("new");
    remove_file(&staged)?;
    if install {
        if newer_service() {
            return Err(Failure::Stage);
        }
        let result = install_image(&source, &target, &mut WindowsService, managed);
        let _ = remove_file(&staged);
        result?;
    } else {
        let _ = send_request(&PipeRequest::ClearCache);
        uninstall_image(&target, &mut WindowsService)?;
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

fn uninstall_image(target: &Path, service: &mut impl Service) -> Result {
    service.stop()?;
    service.remove()?;
    if !wait_until(|| remove_file(target).is_ok()) {
        return Err(Failure::Uninstall);
    }
    remove_file(&target.with_extension("previous"))?;
    remove_file(&target.with_extension("release"))?;
    remove_file(&target.with_extension("owner"))
}

fn publish_marker(target: &Path, extension: &str, value: &str) -> Result {
    use std::io::Write;
    let staged = target.with_extension("new");
    let mut file = File::create_new(&staged).map_err(|_| Failure::Stage)?;
    let write = file
        .write_all(value.as_bytes())
        .and_then(|_| file.sync_all());
    drop(file);
    if write.is_err() || fs::rename(&staged, target.with_extension(extension)).is_err() {
        let _ = remove_file(&staged);
        return Err(Failure::Stage);
    }
    Ok(())
}

fn install_image(
    source: &Path,
    target: &Path,
    service: &mut impl Service,
    managed: bool,
) -> Result {
    let staged = target.with_extension("new");
    let previous = target.with_extension("previous");
    let old_release = previous_release(target)?;
    let mut marked = false;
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
        service.start(Some(BUNDLED_SERVICE_VERSION))?;
        publish_marker(target, "release", SERVICE_RELEASE)?;
        marked = true;
        // Ownership is the last commit point.
        if managed {
            publish_marker(target, "owner", source.to_str().ok_or(Failure::Stage)?)?;
        } else {
            // A manual portable/development install has no installer owner.
            remove_file(&target.with_extension("owner")).map_err(|_| Failure::Stage)?;
        }
        Ok(())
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
            let restore_marker = if marked {
                match old_release {
                    Some(value) => publish_marker(target, "release", &value),
                    None => remove_file(&target.with_extension("release")),
                }
            } else {
                Ok(())
            };
            if restart {
                service.start(None)?;
            }
            restore_marker?;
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
        assert_eq!(install_image(&source, &target, service, true), expected);
        assert_eq!(owns_service(&target, &source), expected.is_ok());
        if expected.is_ok() {
            assert_eq!(
                fs::read_to_string(target.with_extension("release")).unwrap(),
                SERVICE_RELEASE
            );
            fs::remove_file(target.with_extension("release")).unwrap();
            fs::remove_file(target.with_extension("owner")).unwrap();
        }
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
    fn system_sc_exe_resolves_absolute_system32_path() {
        let exe = system_sc_exe().expect("System32\\sc.exe should resolve");
        assert!(exe.is_absolute());
        assert!(exe.is_file());
        assert!(
            exe.file_name()
                .is_some_and(|n| n.eq_ignore_ascii_case("sc.exe"))
        );
    }

    #[test]
    fn service_dir_sddl_is_protected_and_rejects_junctions() {
        use windows::Win32::Security::{
            CreateWellKnownSid, EqualSid, GetSecurityDescriptorControl, SE_DACL_PROTECTED,
            WinBuiltinAdministratorsSid,
        };

        let sd = parse_sddl(SERVICE_DIR_SDDL).expect("SERVICE_DIR_SDDL must parse");
        let mut owner = PSID::default();
        let mut defaulted = FALSE;
        unsafe { GetSecurityDescriptorOwner(sd.0, &mut owner, &mut defaulted) }.unwrap();
        let mut admin_buf = [0u8; 68];
        let mut admin_size = admin_buf.len() as u32;
        let admin_sid = PSID(admin_buf.as_mut_ptr().cast());
        unsafe {
            CreateWellKnownSid(
                WinBuiltinAdministratorsSid,
                None,
                admin_sid,
                &mut admin_size,
            )
        }
        .unwrap();
        assert!(unsafe { EqualSid(owner, admin_sid) }.is_ok());

        let mut control = 0u16;
        let mut revision = 0u32;
        unsafe { GetSecurityDescriptorControl(sd.0, &mut control, &mut revision) }.unwrap();
        assert_ne!(control & SE_DACL_PROTECTED.0, 0);

        let root = std::env::temp_dir().join(format!("vf-setup-sec-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir(&root).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(root.clone());

        let real_dir = root.join("real");
        let junction = root.join("junction");
        fs::create_dir(&real_dir).unwrap();
        assert!(reject_reparse_point(&real_dir).unwrap().is_some());

        // Apply a protected DACL to our own temp directory to exercise SetNamedSecurityInfoW.
        apply_service_security(
            &real_dir,
            "D:P(A;OICI;GA;;;SY)(A;OICI;GA;;;BA)(A;OICI;GA;;;OW)(A;OICI;GRGX;;;AU)",
            false,
        )
        .unwrap();

        let status = Command::new("cmd.exe")
            .args([
                "/C",
                "mklink",
                "/J",
                &junction.to_string_lossy(),
                &real_dir.to_string_lossy(),
            ])
            .creation_flags(0x0800_0000)
            .status()
            .unwrap();
        assert!(status.success());
        assert!(matches!(
            reject_reparse_point(&junction),
            Err(Failure::Stage)
        ));
        assert_eq!(
            ensure_secure_service_dir(&junction, &junction.join("VeloFilesIndexService.exe")),
            Err(Failure::Stage)
        );
    }

    #[test]
    fn managed_first_install_and_uninstall() {
        let dir = std::env::temp_dir().join(format!("vf-managed-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let target = dir.join("index.exe");
        let source = dir.join("bundle.exe");
        fs::write(&source, b"new").unwrap();
        let mut svc = FakeService::default();
        install_image(&source, &target, &mut svc, true).unwrap();
        assert!(owns_service(&target, &source));
        uninstall_image(&target, &mut svc).unwrap();
        assert_eq!(svc.calls, ["stop", "register", "start", "stop", "delete"]);
        fs::remove_file(source).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn service_takeover_is_committed_only_after_a_healthy_start() {
        let dir = std::env::temp_dir().join(format!("vf-owner-switch-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let target = dir.join("index.exe");
        let a = dir.join("A.exe");
        let b = dir.join("B.exe");
        fs::write(&a, b"installed").unwrap();
        fs::write(&b, b"portable").unwrap();
        let mut svc = FakeService::default();
        install_image(&a, &target, &mut svc, true).unwrap();
        svc.initial = Some(SERVICE_RUNNING);
        assert!(owns_service(&target, &dir.join("a.exe")));
        assert!(!owns_service(&target, &b));
        svc.fail_new = true;
        assert_eq!(
            install_image(&b, &target, &mut svc, false),
            Err(Failure::Restored)
        );
        assert!(owns_service(&target, &a));
        assert_eq!(fs::read(&target).unwrap(), b"installed");
        svc.fail_new = false;
        install_image(&b, &target, &mut svc, false).unwrap();
        assert!(!target.with_extension("owner").exists());
        assert!(!owns_service(&target, &a));
        assert_eq!(fs::read(&target).unwrap(), b"portable");
        install_image(&a, &target, &mut svc, true).unwrap();
        install_image(&b, &target, &mut svc, true).unwrap();
        assert!(!owns_service(&target, &a));
        assert!(owns_service(&target, &b));
        uninstall_image(&target, &mut svc).unwrap();
        fs::remove_file(a).unwrap();
        fs::remove_file(b).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn refuses_downgrade_before_touching_stopped_service() {
        let dir = std::env::temp_dir().join(format!("vf-release-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let target = dir.join("service.exe");
        fs::write(&target, b"newer").unwrap();
        let mut svc = FakeService {
            initial: Some(SERVICE_STOPPED),
            ..Default::default()
        };
        for release in [
            format!("{BUNDLED_SERVICE_VERSION}/{}", BUNDLED_SERVICE_BUILD + 1),
            "999.0.0/1".into(),
            "invalid".into(),
        ] {
            fs::write(target.with_extension("release"), release).unwrap();
            assert_eq!(
                install_image(&target, &target, &mut svc, true),
                Err(Failure::Stage)
            );
            assert!(svc.calls.is_empty());
            assert_eq!(fs::read(&target).unwrap(), b"newer");
            assert!(!target.with_extension("new").exists());
        }
        fs::remove_file(target.with_extension("release")).unwrap();
        fs::remove_file(target).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn failed_owner_commit_rolls_back_service() {
        let dir = std::env::temp_dir().join(format!("vf-owner-fail-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let target = dir.join("index.exe");
        let source = dir.join("bundle.exe");
        fs::write(&target, b"old").unwrap();
        fs::write(&source, b"new").unwrap();
        fs::create_dir(target.with_extension("owner")).unwrap();
        fs::write(target.with_extension("release"), "0.9.0/1").unwrap();
        let mut svc = FakeService {
            initial: Some(SERVICE_RUNNING),
            ..Default::default()
        };
        assert_eq!(
            install_image(&source, &target, &mut svc, true),
            Err(Failure::Restored)
        );
        assert_eq!(svc.calls, ["stop", "start", "stop", "restart old"]);
        assert_eq!(fs::read(&target).unwrap(), b"old");
        assert_eq!(
            install_image(&source, &target, &mut svc, false),
            Err(Failure::Restored)
        );
        assert_eq!(fs::read(&target).unwrap(), b"old");
        assert_eq!(
            fs::read_to_string(target.with_extension("release")).unwrap(),
            "0.9.0/1"
        );
        fs::remove_file(target.with_extension("release")).unwrap();
        fs::remove_dir(target.with_extension("owner")).unwrap();
        fs::remove_file(source).unwrap();
        fs::remove_file(target).unwrap();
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

#[test]
fn uninstall_only_acts_on_the_registered_bundle() {
    let dir = std::env::temp_dir().join(format!("vf-owner-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let target = dir.join("image.exe");
    let current = dir.join("bundle.exe");
    assert!(!owns_service(&target, &current));
    fs::write(target.with_extension("owner"), current.to_str().unwrap()).unwrap();
    assert!(owns_service(&target, &current));
    assert!(!owns_service(&target, &dir.join("other.exe")));
    fs::remove_file(target.with_extension("owner")).unwrap();
    fs::remove_dir(dir).unwrap();
}
