//! One local, user-only pipe per process. Each connection carries one JSON line.
use nsh_core::prelude::*;
use serde::Deserialize;
use std::io;
use std::path::{Component, Path, Prefix};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use tokio::sync::{mpsc, oneshot};
use tokio::time::timeout;
use windows::Win32::Foundation::{CloseHandle, GENERIC_ALL, HANDLE, HWND};
use windows::Win32::Security::{
    ACL_REVISION, AddAccessAllowedAce, GetTokenInformation, InitializeAcl,
    InitializeSecurityDescriptor, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, SECURITY_DESCRIPTOR,
    SetSecurityDescriptorDacl, TOKEN_QUERY, TOKEN_USER, TokenUser,
};
use windows::Win32::System::SystemServices::SECURITY_DESCRIPTOR_REVISION;
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
use windows::Win32::UI::WindowsAndMessaging::{
    GA_ROOT, GetAncestor, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
};

const MAX_REQUEST: u64 = 64 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

pub fn window_title(raw: &str) -> Option<String> {
    let hwnd = HWND(raw.parse::<usize>().ok()? as *mut _);
    let mut pid = 0;
    let mut text = [0u16; 128];
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        // NSH also owns a hidden top-level window with the primary window's caption.
        if pid != std::process::id()
            || GetAncestor(hwnd, GA_ROOT) != hwnd
            || !IsWindowVisible(hwnd).as_bool()
        {
            return None;
        }
        let len = GetWindowTextW(hwnd, &mut text);
        (len > 0).then(|| String::from_utf16_lossy(&text[..len as usize]))
    }
}

fn create_pipe(name: &str) -> io::Result<NamedPipeServer> {
    // Aligned storage for TOKEN_USER + SID, and one ACL + access-allowed ACE.
    // Both buffers live through CreateNamedPipeW, which copies the descriptor.
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token)?;
        let mut user = [0usize; 64];
        let result = GetTokenInformation(
            token,
            TokenUser,
            Some(user.as_mut_ptr().cast()),
            size_of_val(&user) as u32,
            &mut 0,
        );
        let _ = CloseHandle(token);
        result?;
        let sid = (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        let mut storage = [0usize; 64];
        let acl = storage.as_mut_ptr().cast();
        InitializeAcl(acl, size_of_val(&storage) as u32, ACL_REVISION)?;
        AddAccessAllowedAce(acl, ACL_REVISION, GENERIC_ALL.0, sid)?;
        let mut descriptor = SECURITY_DESCRIPTOR::default();
        let sd = PSECURITY_DESCRIPTOR((&raw mut descriptor).cast());
        InitializeSecurityDescriptor(sd, SECURITY_DESCRIPTOR_REVISION)?;
        SetSecurityDescriptorDacl(sd, true, Some(acl), false)?;
        let mut attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd.0,
            ..Default::default()
        };
        ServerOptions::new()
            .first_pipe_instance(true)
            .max_instances(1)
            .reject_remote_clients(true)
            .create_with_security_attributes_raw(name, (&raw mut attributes).cast())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Command {
    method: String,
    hwnd: Option<String>,
    path: Option<String>,
}

fn valid_path(path: &str) -> bool {
    let target = Path::new(path);
    let Some(Component::Prefix(prefix)) = target.components().next() else {
        return false;
    };
    target.is_absolute()
        && matches!(prefix.kind(), Prefix::Disk(_) | Prefix::UNC(_, _))
        && !path[prefix.as_os_str().len()..].contains([':', '\0', '*', '?', '"', '<', '>', '|'])
        && !path
            .split(['/', '\\'])
            .any(|s| s == "." || s == ".." || s.ends_with(['.', ' ']))
}

async fn validate(bytes: &[u8]) -> Result<Command, &'static str> {
    let mut command: Command = serde_json::from_slice(bytes).map_err(|_| "invalidRequest")?;
    if let Some(hwnd) = &command.hwnd
        && (hwnd.parse::<usize>().unwrap_or(0) == 0 || command.method == "openNewWindow")
    {
        return Err("invalidWindow");
    }
    match command.method.as_str() {
        "getCurrentFolder" | "getTabs" if command.path.is_none() => return Ok(command),
        "openFolder" | "openNewTab" | "openNewWindow" | "openFolderAndSelectFile" => {}
        _ => return Err("invalidRequest"),
    }
    let path = command.path.as_mut().ok_or("invalidPath")?;
    *path = path.replace('/', "\\");
    if !valid_path(path) {
        return Err("invalidPath");
    }
    let metadata = tokio::fs::metadata(&path)
        .await
        .map_err(|_| "pathUnavailable")?;
    if command.method == "openFolderAndSelectFile" {
        if Path::new(path).parent().is_none() {
            return Err("invalidPath");
        }
    } else if !metadata.is_dir() {
        return Err("notDirectory");
    }
    Ok(command)
}

struct Request {
    command: Command,
    deadline: f64,
    reply: oneshot::Sender<String>,
}

async fn dispatch(bytes: &[u8], send: &mpsc::Sender<Request>) -> Result<String, &'static str> {
    let deadline = (SystemTime::now() + REQUEST_TIMEOUT)
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as f64;
    let command = validate(bytes).await?;
    let (reply, answer) = oneshot::channel();
    send.send(Request {
        command,
        deadline,
        reply,
    })
    .await
    .map_err(|_| "unavailable")?;
    let result = answer.await.map_err(|_| "unavailable")?;
    if result.len() > 1024 * 1024 {
        return Err("responseTooLarge");
    }
    Ok(result)
}

async fn exchange(pipe: &mut NamedPipeServer, send: &mpsc::Sender<Request>) -> io::Result<()> {
    let mut bytes = Vec::new();
    let mut reader = BufReader::new((&mut *pipe).take(MAX_REQUEST + 1));
    reader.read_until(b'\n', &mut bytes).await?;
    let response = if bytes.len() as u64 > MAX_REQUEST {
        Err("requestTooLarge")
    } else if bytes.pop() != Some(b'\n') {
        Err("invalidRequest")
    } else {
        timeout(REQUEST_TIMEOUT, dispatch(&bytes, send))
            .await
            .unwrap_or(Err("timeout"))
    }
    .unwrap_or_else(|error| serde_json::json!({"ok": false, "error": error}).to_string());
    pipe.write_all(response.as_bytes()).await?;
    pipe.write_all(b"\n").await?;
    // DisconnectNamedPipe discards unread data. Give the client time to read and close.
    let _ = timeout(Duration::from_secs(1), pipe.read_u8()).await;
    Ok(())
}

fn start(name: &str) -> io::Result<(mpsc::Receiver<Request>, Stop)> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let mut pipe = {
        let _guard = runtime.enter();
        create_pipe(name)?
    };
    let (send, receive) = mpsc::channel(1);
    let (cancel, cancelled) = oneshot::channel();
    let worker = std::thread::Builder::new()
        .name("external-navigation".into())
        .spawn(move || {
            runtime.block_on(async move {
                let serve = async {
                    while pipe.connect().await.is_ok() {
                        let _ = timeout(Duration::from_secs(10), exchange(&mut pipe, &send)).await;
                        if pipe.disconnect().is_err() {
                            break;
                        }
                    }
                };
                tokio::select! { _ = cancelled => {}, _ = serve => {} }
            });
            // A pending network filesystem stat must not block shutdown on the UI thread.
            runtime.shutdown_background();
        })?;
    Ok((
        receive,
        Stop::new(move || {
            let _ = cancel.send(());
            let _ = worker.join();
        }),
    ))
}

pub fn listen(
    listener: Callback<(String, String, String, f64), String>,
    cx: CallCx<'_>,
) -> Result<Stop, String> {
    let name = format!(r"\\.\pipe\VeloFiles.Navigation.v1.{}", std::process::id());
    let (mut receive, stop) = start(&name).map_err(|e| e.to_string())?;
    cx.start(async move {
        while let Some(job) = receive.recv().await {
            if job.reply.is_closed() {
                continue;
            }
            let Command { method, hwnd, path } = job.command;
            let result = listener
                .call_async((
                    method,
                    hwnd.unwrap_or_default(),
                    path.unwrap_or_default(),
                    job.deadline,
                ))
                .await
                .unwrap_or_else(|_| r#"{"ok":false,"error":"internalError"}"#.into());
            let _ = job.reply.send(result);
        }
    });
    Ok(stop)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, Write};

    #[test]
    fn accepts_only_ordinary_absolute_windows_paths() {
        for path in [r"C:\", r"D:\照片\春节 2026.jpg", r"\\server\share\folder"] {
            assert!(valid_path(path), "{path}");
        }
        for path in [
            "",
            r"relative",
            r"C:relative",
            r"\rooted",
            r"C:\..\windows",
            r"\\.\pipe\another",
            r"\\?\GLOBALROOT\Device",
            "home://",
            "https://example.org",
            r"C:\file.txt:stream",
            "D:\\a\0b",
        ] {
            assert!(!valid_path(path), "{path}");
        }
    }

    #[tokio::test]
    async fn validates_actions_before_dispatch() {
        for invalid in [
            r#"{"method":"run","path":"cmd.exe"}"#,
            r#"{"method":"openFolder"}"#,
            r#"{"method":"getTabs","hwnd":"0"}"#,
            r#"{"method":"openNewWindow","hwnd":"123"}"#,
            r#"{"method":"getCurrentFolder","extra":true}"#,
            r#"{"method":"getCurrentFolder","path":"somewhere"}"#,
        ] {
            assert!(validate(invalid.as_bytes()).await.is_err(), "{invalid}");
        }
        let file = std::env::current_exe().unwrap();
        let mut request = serde_json::json!({"method":"openFolder","path":file});
        assert_eq!(
            validate(&request.to_string().into_bytes()).await.err(),
            Some("notDirectory")
        );
        request["method"] = "openFolderAndSelectFile".into();
        assert!(validate(request.to_string().as_bytes()).await.is_ok());
        request["method"] = "openNewTab".into();
        request["path"] = serde_json::json!(file.parent());
        assert!(validate(request.to_string().as_bytes()).await.is_ok());
        request["path"] = serde_json::json!(file.join("missing"));
        assert_eq!(
            validate(request.to_string().as_bytes()).await.err(),
            Some("pathUnavailable")
        );
    }

    fn client(name: &str) -> std::fs::File {
        for _ in 0..100 {
            match std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(name)
            {
                Ok(file) => return file,
                Err(err) if err.raw_os_error() == Some(231) => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                Err(err) => panic!("{err}"),
            }
        }
        panic!("pipe stayed busy");
    }

    fn round_trip(name: &str, request: &[u8]) -> serde_json::Value {
        let mut file = client(name);
        file.write_all(request).unwrap();
        let mut line = String::new();
        io::BufReader::new(file).read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }

    #[test]
    fn pipe_reuses_connections_and_stops_with_idle_client() {
        let name = format!(r"\\.\pipe\VeloFiles.Test.{}", std::process::id());
        let (mut receive, stop) = start(&name).unwrap();
        assert!(start(&name).is_err());
        assert_eq!(round_trip(&name, b"bad\n")["error"], "invalidRequest");
        assert_eq!(
            round_trip(&name, &vec![b'x'; MAX_REQUEST as usize + 1])["error"],
            "requestTooLarge"
        );
        let worker = std::thread::spawn(move || {
            while let Some(request) = receive.blocking_recv() {
                assert_eq!(request.command.method, "getTabs");
                request
                    .reply
                    .send(r#"{"ok":true,"path":"照片"}"#.into())
                    .unwrap();
            }
        });
        for _ in 0..3 {
            assert_eq!(
                round_trip(&name, b"{\"method\":\"getTabs\"}\n")["path"],
                "照片"
            );
        }
        let file = client(&name);
        drop(stop);
        drop(file);
        worker.join().unwrap();
        assert!(start(&name).is_ok());
    }
}
