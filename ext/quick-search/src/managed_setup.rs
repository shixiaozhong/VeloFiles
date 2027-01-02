//! Only Inno installations opt into maintenance after a whole-app ZIP
//! update. An extracted ZIP has no matching directory registration.
use super::*;
use std::path::Path;
use windows::Win32::System::Registry::{
    HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ, RegGetValueW, RegSetKeyValueW,
};
use windows::core::{PCWSTR, w};

const KEY: PCWSTR = w!("Software\\VeloFiles\\IndexSetup");
fn read(value: PCWSTR) -> Option<String> {
    let mut buffer = vec![0u16; 32768];
    let mut bytes = (buffer.len() * 2) as u32;
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            KEY,
            value,
            RRF_RT_REG_SZ,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
    }
    .ok()
    .ok()?;
    let data = buffer.get(..bytes as usize / 2)?;
    String::from_utf16(data.strip_suffix(&[0])?).ok()
}

fn matches_install(exe: &Path, dir: Option<&str>) -> bool {
    exe.file_name()
        .is_some_and(|n| n.eq_ignore_ascii_case("VeloFiles.exe"))
        && dir.is_some_and(|dir| exe.parent() == Some(Path::new(dir)))
}
pub(super) fn installed_copy() -> bool {
    std::env::current_exe().is_ok_and(|p| matches_install(&p, read(w!("Directory")).as_deref()))
}

fn should_update(
    release: &str,
    attempt: Option<&str>,
    running: Option<&str>,
    build: Option<u32>,
    compatible: bool,
    differs: bool,
) -> bool {
    if attempt == Some(release) || !differs {
        return false;
    }
    match running.and_then(|v| compare_service_release(v, build)) {
        Some(order) => order.is_gt() || (order.is_eq() && !compatible),
        None => !compatible,
    }
}

fn upgrade() -> Option<()> {
    if !installed_copy() || !is_service_installed() {
        return None;
    }
    let release = format!("service-{SERVICE_RELEASE}");
    let attempt = read(w!("Attempt"));
    if attempt.as_ref() == Some(&release) {
        return None;
    }
    let asset = service_asset(std::env::current_exe().ok()?.parent()?);
    let installed = installed_service_exe_path();
    if !asset.is_file() || !owns_service(&installed, &asset) {
        return None;
    }
    let (version, build, compatible) = match send_request(&PipeRequest::Ping).ok()? {
        PipeResponse::Status {
            service_version,
            service_build,
            filtered_search,
            ..
        } => (service_version, service_build, filtered_search),
        PipeResponse::Error { .. } => {
            // The original protocol has no passive status probe. Only
            // attach to a legacy search service when search was enabled.
            if !crate::index::search_enabled() {
                return None;
            }
            let PipeResponse::Status {
                service_version,
                service_build,
                ..
            } = send_request(&PipeRequest::Status {
                folder_sizes: false,
            })
            .ok()?
            else {
                return None;
            };
            (service_version, service_build, false)
        }
        _ => return None,
    };
    if !should_update(
        &release,
        attempt.as_deref(),
        version.as_deref(),
        build,
        compatible,
        files_differ(&asset, &installed),
    ) {
        return None;
    }
    // Persist before elevation so declining once never creates a prompt loop.
    let text: Vec<_> = release.encode_utf16().chain([0]).collect();
    unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            KEY,
            w!("Attempt"),
            REG_SZ.0,
            Some(text.as_ptr().cast()),
            (text.len() * 2) as u32,
        )
    }
    .ok()
    .ok()?;
    run_setup("--update-managed").ok()
}

pub(crate) fn schedule() {
    static START: std::sync::Once = std::sync::Once::new();
    START.call_once(|| {
        let _ = std::thread::Builder::new()
            .name("index-package-check".into())
            .spawn(upgrade);
    });
}

#[test]
fn zip_and_portable_maintenance_policy() {
    let exe = Path::new(r"F:\Apps\VeloFiles.exe");
    assert!(matches_install(exe, Some(r"F:\Apps")));
    assert!(!matches_install(exe, None));
    assert!(!matches_install(exe, Some(r"F:\Extracted")));
    let v = Some(BUNDLED_SERVICE_VERSION);
    let b = Some(BUNDLED_SERVICE_BUILD);
    assert!(should_update(
        "new",
        Some("old"),
        Some("0.1.0"),
        None,
        true,
        true
    ));
    assert!(!should_update("new", Some("new"), v, None, true, true));
    assert!(!should_update(
        "new",
        None,
        Some("999.0.0"),
        None,
        false,
        true
    ));
    assert!(should_update("new", None, v, None, true, true));
    assert!(!should_update("new", None, v, None, true, false));
    assert!(!should_update("new", None, v, b, true, true));
    assert!(should_update("new", None, v, b, false, true));
    assert!(!should_update(
        "new",
        None,
        v,
        Some(BUNDLED_SERVICE_BUILD + 1),
        false,
        true
    ));
}
