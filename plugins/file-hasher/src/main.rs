//! Official VeloFiles Sidecar Plugin: `official.file-hasher`.
//!
//! Streaming multi-algorithm file hasher (MD5, SHA-1, SHA-256, SHA-512) and
//! clipboard checksum verifier.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};
use sha1::Sha1;
use sha2::{Digest, Sha256, Sha512};

const CHUNK_SIZE: usize = 256 * 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActionEntry {
    path: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    is_dir: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActionRequest {
    #[serde(default)]
    action_id: String,
    #[serde(default)]
    entries: Vec<ActionEntry>,
    #[serde(default)]
    settings: HashMap<String, serde_json::Value>,
    #[serde(default)]
    locale: String,
    #[serde(default)]
    clipboard_text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ActionResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    is_error: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    clipboard_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

/// Pure-Rust RFC 1321 streaming MD5 implementation (zero extra crate dependencies).
struct Md5Hasher {
    state: [u32; 4],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
}

impl Md5Hasher {
    fn new() -> Self {
        Self {
            state: [0x6745_2301, 0xefcd_ab89, 0x98ba_dcfe, 0x1032_5476],
            buf: [0u8; 64],
            buf_len: 0,
            total_len: 0,
        }
    }

    fn update(&mut self, mut input: &[u8]) {
        self.total_len = self.total_len.wrapping_add(input.len() as u64);
        if self.buf_len > 0 {
            let need = 64 - self.buf_len;
            if input.len() < need {
                self.buf[self.buf_len..self.buf_len + input.len()].copy_from_slice(input);
                self.buf_len += input.len();
                return;
            }
            self.buf[self.buf_len..64].copy_from_slice(&input[..need]);
            let block = self.buf;
            self.compress(&block);
            self.buf_len = 0;
            input = &input[need..];
        }
        while input.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&input[..64]);
            self.compress(&block);
            input = &input[64..];
        }
        if !input.is_empty() {
            self.buf[..input.len()].copy_from_slice(input);
            self.buf_len = input.len();
        }
    }

    fn finalize(mut self) -> [u8; 16] {
        let bit_len = self.total_len.wrapping_mul(8);
        self.update(&[0x80]);
        let pad_len = if self.buf_len <= 56 {
            56 - self.buf_len
        } else {
            120 - self.buf_len
        };
        self.update(&vec![0u8; pad_len]);
        self.update(&bit_len.to_le_bytes());

        let mut out = [0u8; 16];
        for (i, word) in self.state.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&word.to_le_bytes());
        }
        out
    }

    fn compress(&mut self, block: &[u8; 64]) {
        const S: [u32; 64] = [
            7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14,
            20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11,
            16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
        ];
        const K: [u32; 64] = [
            0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613,
            0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193,
            0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d,
            0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
            0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122,
            0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
            0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244,
            0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
            0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
            0xeb86d391,
        ];

        let mut m = [0u32; 16];
        for i in 0..16 {
            m[i] = u32::from_le_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }

        let [mut a, mut b, mut c, mut d] = self.state;
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let temp = d;
            d = c;
            c = b;
            let sum = a
                .wrapping_add(f)
                .wrapping_add(K[i])
                .wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(S[i]));
            a = temp;
        }

        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(b);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
    }
}

fn to_hex(bytes: &[u8], uppercase: bool) -> String {
    const LOWER: &[u8; 16] = b"0123456789abcdef";
    const UPPER: &[u8; 16] = b"0123456789ABCDEF";
    let table = if uppercase { UPPER } else { LOWER };
    let mut s = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        s.push(table[(b >> 4) as usize] as char);
        s.push(table[(b & 0x0f) as usize] as char);
    }
    s
}

struct AllHashes {
    md5: String,
    sha1: String,
    sha256: String,
    sha512: String,
}

fn open_selected(path: &Path) -> std::io::Result<File> {
    #[cfg(windows)]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--selected-files-v1")) {
        use std::os::windows::io::FromRawHandle;
        let handle = path.to_str().and_then(|s| s.strip_prefix("handle-"))
            .and_then(|s| s.parse::<usize>().ok()).filter(|n| *n > 0 && *n < usize::MAX)
            .ok_or(std::io::ErrorKind::InvalidInput)?;
        // The broker duplicates one unique read-only handle per file into this
        // process. Each action consumes each entry at most once.
        return Ok(unsafe { File::from_raw_handle(handle as _) });
    }
    File::open(path)
}

fn compute_sha256(path: &Path, uppercase: bool) -> Result<String, String> {
    let mut file =
        open_selected(path).map_err(|e| format!("Failed to open “{}”: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; CHUNK_SIZE];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Read failed for “{}”: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(to_hex(&hasher.finalize(), uppercase))
}

fn compute_all_hashes(path: &Path, uppercase: bool) -> Result<AllHashes, String> {
    let mut file =
        open_selected(path).map_err(|e| format!("Failed to open “{}”: {e}", path.display()))?;
    let mut md5 = Md5Hasher::new();
    let mut sha1 = Sha1::new();
    let mut sha256 = Sha256::new();
    let mut sha512 = Sha512::new();
    let mut buf = vec![0u8; CHUNK_SIZE];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Read failed for “{}”: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        let slice = &buf[..n];
        md5.update(slice);
        sha1.update(slice);
        sha256.update(slice);
        sha512.update(slice);
    }
    Ok(AllHashes {
        md5: to_hex(&md5.finalize(), uppercase),
        sha1: to_hex(&sha1.finalize(), uppercase),
        sha256: to_hex(&sha256.finalize(), uppercase),
        sha512: to_hex(&sha512.finalize(), uppercase),
    })
}

fn extract_candidate_hash(raw: &str) -> Option<(&'static str, String)> {
    // Scan whitespace/punctuation-delimited tokens for a valid 32/40/64/128-char hex digest.
    for token in raw.split(|c: char| !c.is_ascii_hexdigit()) {
        let algo = match token.len() {
            32 => Some("MD5"),
            40 => Some("SHA-1"),
            64 => Some("SHA-256"),
            128 => Some("SHA-512"),
            _ => None,
        };
        if let Some(name) = algo {
            return Some((name, token.to_ascii_lowercase()));
        }
    }
    None
}

fn run() -> Result<ActionResponse, String> {
    let mut input = String::new();
    std::io::stdin()
        .read_to_string(&mut input)
        .map_err(|e| format!("Failed to read stdin: {e}"))?;
    let req: ActionRequest =
        serde_json::from_str(&input).map_err(|e| format!("Invalid action request: {e}"))?;
    let is_zh = req.locale.to_ascii_lowercase().starts_with("zh");
    let uppercase = req
        .settings
        .get("uppercase")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let files: Vec<&ActionEntry> = req.entries.iter().filter(|e| !e.is_dir).collect();
    if files.is_empty() {
        return Ok(ActionResponse {
            ok: true,
            message: Some(if is_zh {
                "请先选择至少一个文件。".to_owned()
            } else {
                "Select at least one file first.".to_owned()
            }),
            is_error: Some(true),
            clipboard_text: None,
            error: None,
        });
    }

    match req.action_id.as_str() {
        "copy-sha256" => {
            if files.len() == 1 {
                let f = files[0];
                let digest = compute_sha256(Path::new(&f.path), uppercase)?;
                let short = &digest[..digest.len().min(16)];
                Ok(ActionResponse {
                    ok: true,
                    message: Some(if is_zh {
                        format!("已复制 SHA-256：{short}…")
                    } else {
                        format!("Copied SHA-256: {short}…")
                    }),
                    is_error: None,
                    clipboard_text: Some(digest),
                    error: None,
                })
            } else {
                let mut lines = Vec::with_capacity(files.len());
                for f in &files {
                    let digest = compute_sha256(Path::new(&f.path), uppercase)?;
                    let label = if f.name.is_empty() {
                        Path::new(&f.path)
                            .file_name()
                            .and_then(|s| s.to_str())
                            .unwrap_or(&f.path)
                    } else {
                        f.name.as_str()
                    };
                    lines.push(format!("{digest}  {label}"));
                }
                Ok(ActionResponse {
                    ok: true,
                    message: Some(if is_zh {
                        format!("已复制 {} 个文件的 SHA-256 清单。", files.len())
                    } else {
                        format!("Copied SHA-256 checksums for {} file(s).", files.len())
                    }),
                    is_error: None,
                    clipboard_text: Some(lines.join("\n")),
                    error: None,
                })
            }
        }
        "copy-all-hashes" => {
            let f = files[0];
            let all = compute_all_hashes(Path::new(&f.path), uppercase)?;
            let label = if f.name.is_empty() {
                Path::new(&f.path)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or(&f.path)
            } else {
                f.name.as_str()
            };
            let report = format!(
                "File: {label}\nMD5:     {}\nSHA-1:   {}\nSHA-256: {}\nSHA-512: {}",
                all.md5, all.sha1, all.sha256, all.sha512
            );
            Ok(ActionResponse {
                ok: true,
                message: Some(if is_zh {
                    format!("已复制「{label}」的全部哈希（MD5 / SHA-1 / SHA-256 / SHA-512）。")
                } else {
                    format!("Copied MD5, SHA-1, SHA-256, and SHA-512 for “{label}”.")
                }),
                is_error: None,
                clipboard_text: Some(report),
                error: None,
            })
        }
        "verify-clipboard-hash" => {
            let f = files[0];
            let Some((algo, expected)) = extract_candidate_hash(&req.clipboard_text) else {
                return Ok(ActionResponse {
                    ok: true,
                    message: Some(if is_zh {
                        "剪贴板中未检测到有效的 MD5 / SHA-1 / SHA-256 / SHA-512 哈希值。".to_owned()
                    } else {
                        "No valid MD5, SHA-1, SHA-256, or SHA-512 hash found in clipboard."
                            .to_owned()
                    }),
                    is_error: Some(true),
                    clipboard_text: None,
                    error: None,
                });
            };
            let all = compute_all_hashes(Path::new(&f.path), false)?;
            let actual = match algo {
                "MD5" => &all.md5,
                "SHA-1" => &all.sha1,
                "SHA-256" => &all.sha256,
                _ => &all.sha512,
            };
            if actual == &expected {
                Ok(ActionResponse {
                    ok: true,
                    message: Some(if is_zh {
                        format!("✓ {algo} 校验一致（{}…）", &actual[..12])
                    } else {
                        format!("✓ {algo} matches clipboard ({}…)", &actual[..12])
                    }),
                    is_error: Some(false),
                    clipboard_text: None,
                    error: None,
                })
            } else {
                Ok(ActionResponse {
                    ok: true,
                    message: Some(if is_zh {
                        format!(
                            "✗ {algo} 校验不匹配！文件为 {}…，剪贴板为 {}…",
                            &actual[..12],
                            &expected[..12]
                        )
                    } else {
                        format!(
                            "✗ {algo} mismatch! File: {}… vs Clipboard: {}…",
                            &actual[..12],
                            &expected[..12]
                        )
                    }),
                    is_error: Some(true),
                    clipboard_text: None,
                    error: None,
                })
            }
        }
        other => Err(format!("Unknown file-hasher action: {other}")),
    }
}

fn main() {
    let resp = match run() {
        Ok(r) => r,
        Err(err) => ActionResponse {
            ok: false,
            message: None,
            is_error: None,
            clipboard_text: None,
            error: Some(err),
        },
    };
    let line = serde_json::to_string(&resp)
        .unwrap_or_else(|_| "{\"ok\":false,\"error\":\"Serialization failed\"}".to_owned());
    let stdout = std::io::stdout();
    let mut out = stdout.lock();
    let _ = out.write_all(line.as_bytes());
    let _ = out.write_all(b"\n");
    let _ = out.flush();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_rfc_test_vectors() {
        let dir = std::env::temp_dir().join(format!("vf_hasher_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let p = dir.join("abc.txt");
        std::fs::write(&p, b"abc").unwrap();

        let all = compute_all_hashes(&p, false).unwrap();
        assert_eq!(all.md5, "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(all.sha1, "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(
            all.sha256,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            all.sha512,
            "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f"
        );
        assert_eq!(
            extract_candidate_hash("sha256: BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD  abc.txt"),
            Some(("SHA-256", all.sha256.clone()))
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
