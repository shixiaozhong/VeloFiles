use nsh_core::prelude::*;

/// How the address bar should handle a resolved target.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum AddressKind {
    /// Navigate in the originating pane.
    Directory,
    /// Open an existing file, including browsable archives.
    File,
    /// Launch a program by its fully qualified path.
    Program,
    /// Open a registered protocol through the default handler.
    Uri,
    /// Show a non-filesystem namespace in Windows Explorer.
    Shell,
}

/// A Windows address resolved without executing user input.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AddressTarget {
    /// Action to take on submission.
    pub kind: AddressKind,
    /// Absolute filesystem path, URI or shell parsing name.
    pub target: String,
    /// Original Windows command line after the program name.
    pub parameters: String,
}

#[cfg(windows)]
pub(crate) use win::{launch, resolve};

#[cfg(windows)]
mod win {
    use super::{AddressKind, AddressTarget};
    use crate::open::{format_explorer_shell_arg, has_uri_scheme, shell_execute, wide};
    use crate::terminal::is_runnable_file;
    use std::path::{Path, PathBuf};
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::System::Environment::ExpandEnvironmentStringsW;
    use windows::Win32::System::Registry::{
        HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ, RegGetValueW,
    };
    use windows::Win32::UI::Shell::{IShellItem, SHCreateItemFromParsingName, SIGDN_FILESYSPATH};
    use windows::core::PCWSTR;

    fn target(kind: AddressKind, value: &str) -> AddressTarget {
        AddressTarget {
            kind,
            target: value.into(),
            parameters: String::new(),
        }
    }

    fn unquote(s: &str) -> &str {
        s.strip_prefix('"')
            .and_then(|v| v.strip_suffix('"'))
            .unwrap_or(s)
    }

    fn expand(s: &str) -> Result<String, String> {
        if !s.contains('%') {
            return Ok(s.into());
        }
        let src = wide(s);
        let mut buf = vec![0; 32768];
        let size =
            unsafe { ExpandEnvironmentStringsW(PCWSTR(src.as_ptr()), Some(&mut buf)) } as usize;
        if size == 0 || size > buf.len() {
            return Err(format!("Could not expand “{s}”."));
        }
        Ok(String::from_utf16_lossy(&buf[..size - 1]))
    }

    fn shell_target(name: String) -> Result<AddressTarget, String> {
        crate::sta::call(std::time::Duration::from_secs(5), move |_| {
            let w = wide(&name);
            let item: IShellItem = unsafe { SHCreateItemFromParsingName(PCWSTR(w.as_ptr()), None) }
                .map_err(|_| format!("“{name}” does not exist."))?;
            let Ok(raw) = (unsafe { item.GetDisplayName(SIGDN_FILESYSPATH) }) else {
                return Ok(target(AddressKind::Shell, &name));
            };
            let path = unsafe { raw.to_string() };
            unsafe { CoTaskMemFree(Some(raw.0.cast_const().cast())) };
            let path = path.map_err(|e| e.to_string())?;
            Ok(filesystem_target(&path, Path::new(&path).is_dir()))
        })
        .ok_or_else(|| "Windows Shell timed out.".to_string())?
    }

    fn filesystem_target(path: &str, is_dir: bool) -> AddressTarget {
        target(
            if is_dir {
                AddressKind::Directory
            } else {
                AddressKind::File
            },
            path,
        )
    }

    fn working_directory(directory: &str) -> PathBuf {
        if Path::new(directory).is_absolute() {
            return directory.into();
        }
        // Home, tags and other virtual panes have no filesystem working directory.
        std::env::var_os("USERPROFILE")
            .map(PathBuf::from)
            .unwrap_or_default()
    }

    fn absolute(dir: &Path, value: &str) -> Option<PathBuf> {
        let mut path = dir.join(value);
        if value.len() == 2 && value.ends_with(':') {
            path.push(r"\");
        }
        // Resolve dots against the pane without dereferencing junctions or adding a verbatim prefix.
        if !path.is_absolute() {
            return None;
        }
        std::path::absolute(path).ok()
    }

    fn registered_program(name: &str) -> Option<PathBuf> {
        let key = wide(&format!(
            r"Software\Microsoft\Windows\CurrentVersion\App Paths\{name}"
        ));
        let mut buf = vec![0u16; 32768];
        for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            let mut size = (buf.len() * 2) as u32;
            let status = unsafe {
                RegGetValueW(
                    root,
                    PCWSTR(key.as_ptr()),
                    PCWSTR::null(),
                    RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ,
                    None,
                    Some(buf.as_mut_ptr().cast()),
                    Some(&mut size),
                )
            };
            if status.is_ok() && size >= 2 {
                let value = String::from_utf16_lossy(&buf[..size as usize / 2 - 1]);
                let path = PathBuf::from(unquote(value.trim()));
                if path.is_absolute() && is_runnable_file(&path) {
                    return Some(path);
                }
            }
        }
        None
    }

    fn is_program(path: &Path) -> bool {
        path.extension().is_some_and(|ext| {
            ["exe", "com", "bat", "cmd"]
                .iter()
                .any(|s| ext.eq_ignore_ascii_case(s))
        })
    }

    fn find_program(name: &str, dir: &Path) -> Option<PathBuf> {
        if name.is_empty() || name.contains(['"', '*', '?', '|', '<', '>']) {
            return None;
        }
        if name.contains(['\\', '/', ':']) {
            let path = absolute(dir, name)?;
            return (is_program(&path) && is_runnable_file(&path)).then_some(path);
        }
        // Never search the folder being browsed for an implicit executable. In particular,
        // "cmd" must not run a cmd.exe dropped alongside a downloaded document.
        let windows = PathBuf::from(std::env::var_os("SystemRoot")?);
        let path = std::env::var_os("PATH").unwrap_or_default();
        let dirs: Vec<_> = [windows.clone(), windows.join("System32")]
            .into_iter()
            .chain(std::env::split_paths(&path))
            .filter(|p| p.is_absolute())
            .collect();
        find_named_program(name, &dirs, registered_program)
    }

    fn find_named_program(
        name: &str,
        dirs: &[PathBuf],
        registered: impl FnOnce(&str) -> Option<PathBuf>,
    ) -> Option<PathBuf> {
        let search = |names: &[&str]| {
            dirs.iter().find_map(|dir| {
                names
                    .iter()
                    .map(|leaf| dir.join(leaf))
                    .find(|p| is_runnable_file(p))
            })
        };
        if is_program(Path::new(name)) {
            return search(&[name]).or_else(|| registered(name));
        }

        // Finish the Shell executable search (including App Paths) before trying
        // batch wrappers. Launching a wrapper would unnecessarily start cmd.exe.
        let exe = format!("{name}.exe");
        search(&[&exe, &format!("{name}.com")])
            .or_else(|| registered(&exe))
            .or_else(|| search(&[&format!("{name}.bat"), &format!("{name}.cmd")]))
    }

    fn split_command(input: &str) -> Option<(&str, &str)> {
        if let Some(quoted) = input.strip_prefix('"') {
            let (name, tail) = quoted.split_once('"')?;
            if !tail.is_empty() && !tail.starts_with(char::is_whitespace) {
                return None;
            }
            return Some((name, tail.trim_start()));
        }
        let (name, tail) = input.split_once(char::is_whitespace).unwrap_or((input, ""));
        Some((name, tail.trim_start()))
    }

    pub fn resolve(raw: &str, directory: &str) -> Result<AddressTarget, String> {
        let input = raw.trim();
        let missing = || format!("“{input}” does not exist.");
        if input.is_empty() || input.contains(['\0', '\r', '\n']) {
            return Err(missing());
        }
        let literal = unquote(input);
        // Preserve percent-encoded URLs. A drive designator is not a URI scheme.
        if literal.starts_with("::{")
            || literal
                .get(..6)
                .is_some_and(|v| v.eq_ignore_ascii_case("shell:"))
        {
            return shell_target(format_explorer_shell_arg(literal));
        }
        if has_uri_scheme(literal) {
            return Ok(target(AddressKind::Uri, literal));
        }
        let dir = working_directory(directory);
        let expanded = expand(literal)?;
        // Try the entire path first, including spaces. Bare program names are looked up
        // separately, even if an executable of the same name exists in this directory.
        if !expanded.contains('"')
            && let Some(path) = absolute(&dir, &expanded)
            && let Ok(meta) = path.metadata()
        {
            if meta.is_dir() || !is_program(&path) {
                return Ok(filesystem_target(&path.to_string_lossy(), meta.is_dir()));
            }
            if expanded.contains(['\\', '/', ':']) {
                return Ok(target(AddressKind::Program, &path.to_string_lossy()));
            }
            // An exact executable filename containing spaces must not be split into
            // an unrelated command and arguments. Require an explicit path for local tools.
            let installed = find_program(&expanded, &dir).ok_or_else(missing)?;
            return Ok(target(AddressKind::Program, &installed.to_string_lossy()));
        }
        // Control Panel applets and MMC consoles open via file association.
        if !expanded.contains(['\\', '/', ':'])
            && Path::new(&expanded).extension().is_some_and(|ext| {
                ext.eq_ignore_ascii_case("msc") || ext.eq_ignore_ascii_case("cpl")
            })
            && let Some(root) = std::env::var_os("SystemRoot")
        {
            let applet = Path::new(&root).join("System32").join(&expanded);
            if applet.is_file() {
                return Ok(target(AddressKind::File, &applet.to_string_lossy()));
            }
        }
        let (name, args) = split_command(input).ok_or_else(missing)?;
        let program = find_program(&expand(name)?, &dir).ok_or_else(missing)?;
        Ok(AddressTarget {
            kind: AddressKind::Program,
            target: program.to_string_lossy().into_owned(),
            parameters: expand(args)?,
        })
    }

    pub fn launch(program: String, parameters: String, directory: String) -> Result<(), String> {
        let path = Path::new(&program);
        let dir = working_directory(&directory);
        if !path.is_absolute()
            || !is_program(path)
            || !is_runnable_file(path)
            || !dir.is_absolute()
            || program.contains('\0')
            || parameters.contains('\0')
            || directory.contains('\0')
        {
            return Err(format!("“{program}” does not exist."));
        }
        shell_execute(&program, Some((dir, parameters)))
    }

    #[test]
    fn executable_search_precedes_batch_wrappers_and_respects_explicit_extensions() {
        use std::fs;
        let root =
            std::env::temp_dir().join(format!("address {:?}", windows::core::GUID::new().unwrap()));
        let dirs = [root.join("first"), root.join("second")];
        for dir in &dirs {
            fs::create_dir_all(dir).unwrap();
        }
        let wrapper = dirs[0].join("studio.cmd");
        let registered = root.join("Editor.exe");
        let native = dirs[1].join("studio.exe");
        fs::write(&wrapper, b"").unwrap();
        fs::write(&registered, b"").unwrap();
        let lookup = |name: &str| (name == "studio.exe").then(|| registered.clone());

        assert_eq!(
            find_named_program("studio", &dirs, |_| None),
            Some(wrapper.clone())
        );
        assert_eq!(find_named_program("studio.exe", &dirs, |_| None), None);
        assert_eq!(
            find_named_program("studio", &dirs, lookup),
            Some(registered.clone())
        );
        fs::write(&native, b"").unwrap();
        assert_eq!(find_named_program("studio", &dirs, lookup), Some(native));
        assert_eq!(
            find_named_program("studio.cmd", &dirs, lookup),
            Some(wrapper)
        );
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(all(windows, test))]
mod tests {
    use super::{AddressKind, launch, resolve};
    use std::{
        env, fs,
        path::Path,
        time::{Duration, Instant},
    };

    #[test]
    fn cmd_uses_system_binary_and_runs_in_browsed_folder() {
        let root = env::temp_dir().join(format!(
            "velofiles address cmd {}",
            windows::core::GUID::new().unwrap().to_u128()
        ));
        fs::create_dir(&root).unwrap();
        let dir = root.to_str().unwrap();
        fs::write(root.join("cmd.exe"), b"shadow").unwrap();
        let cmd = resolve(" CmD ", dir).unwrap();
        assert_eq!(cmd.kind, AddressKind::Program);
        assert_eq!(cmd.parameters, "");
        let system_cmd = Path::new(&env::var_os("SystemRoot").unwrap()).join(r"System32\cmd.exe");
        assert!(
            cmd.target
                .eq_ignore_ascii_case(&system_cmd.to_string_lossy())
        );
        let args = r#"/d /c echo "hello world">result.txt"#;
        let with_args = resolve(&format!("cmd.exe {args}"), dir).unwrap();
        assert!(with_args.target.eq_ignore_ascii_case(&cmd.target));
        assert_eq!(with_args.parameters, args);
        launch(with_args.target, with_args.parameters, dir.to_owned()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while fs::read_to_string(root.join("result.txt"))
            .unwrap_or_default()
            .trim()
            != "\"hello world\""
        {
            assert!(
                Instant::now() < deadline,
                "cmd should write in the browsed folder"
            );
            std::thread::sleep(Duration::from_millis(25));
        }
        // The output can be readable just before cmd releases the working directory.
        while let Err(err) = fs::remove_dir_all(&root) {
            assert!(
                err.raw_os_error() == Some(32) && Instant::now() < deadline,
                "{err}"
            );
            std::thread::sleep(Duration::from_millis(25));
        }
    }

    #[test]
    fn full_paths_and_folders_take_precedence_over_commands() {
        let root = env::temp_dir().join(format!(
            "velofiles address paths {}",
            windows::core::GUID::new().unwrap().to_u128()
        ));
        let dir = root.to_str().unwrap();
        let sub = root.join("cmd");
        fs::create_dir_all(&sub).unwrap();
        fs::write(root.join("notepad 文档.txt"), b"").unwrap();
        assert_eq!(resolve("cmd", dir).unwrap().kind, AddressKind::Directory);
        assert_eq!(resolve("..", sub.to_str().unwrap()).unwrap().target, dir);
        let file = resolve("notepad 文档.txt", dir).unwrap();
        assert_eq!(file.kind, AddressKind::File);
        assert_eq!(resolve(&format!("\"{}\"", file.target), "").unwrap(), file);
        let exe = root.join("my app.exe");
        fs::write(&exe, b"").unwrap();
        let quoted = resolve(&format!(r#""{}" "a b" /flag"#, exe.display()), dir).unwrap();
        assert_eq!(quoted.target, exe.to_str().unwrap());
        assert_eq!(quoted.parameters, r#""a b" /flag"#);
        assert_eq!(
            resolve(exe.to_str().unwrap(), dir).unwrap().target,
            quoted.target
        );
        fs::write(root.join("cmd app.exe"), b"").unwrap();
        assert!(resolve("cmd app.exe", dir).is_err());
        assert!(resolve("cmd\nnotepad", dir).is_err());
        assert!(resolve(r".\missing\app.exe", dir).is_err());
        assert!(resolve(r#""unterminated"#, dir).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn environment_namespace_and_protocol_addresses() {
        let folder = resolve(r"%SystemRoot%\System32", "").unwrap();
        assert_eq!(folder.kind, AddressKind::Directory);
        assert_eq!(resolve("services.msc", "").unwrap().kind, AddressKind::File);
        let control = resolve("control printers", "").unwrap();
        assert_eq!(control.kind, AddressKind::Program);
        assert_eq!(control.parameters, "printers");
        let cmd = resolve(r#""%SystemRoot%\System32\cmd.exe" /k dir"#, "").unwrap();
        assert_eq!(cmd.kind, AddressKind::Program);
        assert_eq!(cmd.parameters, "/k dir");
        assert_eq!(
            resolve("shell:Windows", "").unwrap().kind,
            AddressKind::Directory
        );
        assert_eq!(
            resolve("shell:RecycleBinFolder", "").unwrap().kind,
            AddressKind::Shell
        );
        for value in [
            "ms-settings:display",
            "https://example.org/a%20b?q=%20",
            "steam://open/main",
        ] {
            let uri = resolve(value, "").unwrap();
            assert_eq!(uri.kind, AddressKind::Uri);
            assert_eq!(uri.target, value);
        }
    }
}
