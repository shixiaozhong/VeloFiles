use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};
use std::io::{self, BufReader, Read};
use std::path::Path;
use std::time::UNIX_EPOCH;

use flate2::read::GzDecoder;
use zip::ZipArchive;

use crate::types::{DirListing, FileEntry};

use super::{is_tar_archive, normalize_rel_entry, run_system_tar_output, safe_join};

fn collect_tar_entries<R: Read>(reader: R) -> Result<Vec<(String, bool, f64)>, String> {
    let mut archive = tar::Archive::new(reader);
    let entries = archive
        .entries()
        .map_err(|e| format!("Could not read TAR entries: {e}"))?;
    let mut raw_entries = Vec::new();
    for entry_res in entries {
        let Ok(entry) = entry_res else {
            continue;
        };
        let Ok(path) = entry.path() else {
            continue;
        };
        let norm = normalize_rel_entry(&path.to_string_lossy());
        if norm.is_empty() {
            continue;
        }
        let is_dir = entry.header().entry_type().is_dir();
        let size = if is_dir { 0.0 } else { entry.size() as f64 };
        raw_entries.push((norm, is_dir, size));
    }
    Ok(raw_entries)
}

pub(super) fn list_tar_entries_raw(src: &Path, lower: &str) -> Result<Vec<(String, bool, f64)>, String> {
    if lower.ends_with(".tar") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR archive: {e}"))?;
        collect_tar_entries(BufReader::new(file))
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.GZ archive: {e}"))?;
        collect_tar_entries(GzDecoder::new(BufReader::new(file)))
    } else if lower.ends_with(".tar.bz2") || lower.ends_with(".tbz2") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.BZ2 archive: {e}"))?;
        collect_tar_entries(bzip2_rs::DecoderReader::new(BufReader::new(file)))
    } else if lower.ends_with(".tar.xz") || lower.ends_with(".txz") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.XZ archive: {e}"))?;
        let mut reader = BufReader::new(file);
        let mut decoded = Vec::new();
        lzma_rs::xz_decompress(&mut reader, &mut decoded)
            .map_err(|e| format!("Could not decompress TAR.XZ archive: {e}"))?;
        collect_tar_entries(io::Cursor::new(decoded))
    } else if lower.ends_with(".tar.zst") || lower.ends_with(".tzst") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.ZST archive: {e}"))?;
        let decoder = ruzstd::StreamingDecoder::new(BufReader::new(file))
            .map_err(|e| format!("Could not open ZST stream: {e}"))?;
        collect_tar_entries(decoder)
    } else {
        Err("Unsupported TAR archive format.".to_owned())
    }
}

fn parse_bsdtar_verbose_meta(tvf_line: &str, raw_name: &str) -> (bool, f64) {
    let trimmed = tvf_line.trim_end_matches(['\r', '\n']);
    let is_dir = raw_name.ends_with('/') || trimmed.starts_with('d');
    if is_dir {
        return (true, 0.0);
    }
    let clean_name = raw_name.trim_end_matches('/');
    let prefix = trimmed
        .strip_suffix(raw_name)
        .or_else(|| trimmed.strip_suffix(clean_name))
        .unwrap_or("");
    let tokens: Vec<&str> = prefix.split_whitespace().collect();
    let size = if tokens.len() >= 4 {
        tokens[tokens.len() - 4].parse::<u64>().unwrap_or(0) as f64
    } else {
        0.0
    };
    (false, size)
}

pub(super) fn list_rar_entries_raw(src: &Path) -> Result<Vec<(String, bool, f64)>, String> {
    let tf_out = run_system_tar_output(&[std::ffi::OsStr::new("-tf"), src.as_os_str()])?;
    let tf_text = String::from_utf8_lossy(&tf_out);
    let raw_names: Vec<&str> = tf_text
        .lines()
        .map(|l| l.trim_end_matches('\r'))
        .filter(|l| !l.is_empty())
        .collect();

    let tvf_lines: Vec<String> =
        run_system_tar_output(&[std::ffi::OsStr::new("-tvf"), src.as_os_str()])
            .ok()
            .map(|bytes| {
                String::from_utf8_lossy(&bytes)
                    .lines()
                    .map(|l| l.trim_end_matches('\r').to_owned())
                    .filter(|l| !l.is_empty())
                    .collect()
            })
            .unwrap_or_default();

    let use_tvf = tvf_lines.len() == raw_names.len();
    let mut entries = Vec::with_capacity(raw_names.len());
    for (idx, raw_name) in raw_names.iter().enumerate() {
        let norm = normalize_rel_entry(raw_name);
        if norm.is_empty() {
            continue;
        }
        let (is_dir, size) = if use_tvf {
            parse_bsdtar_verbose_meta(&tvf_lines[idx], raw_name)
        } else {
            (raw_name.ends_with('/'), 0.0)
        };
        entries.push((norm, is_dir, size));
    }
    Ok(entries)
}

/// Lists direct children (virtual folders and files) inside `.zip`, `.3mf`, `.7z`, `.tar.*`, or `.rar`.
pub fn list_archive_dir(archive_path: &str, inner_dir: &str) -> Result<DirListing, String> {
    let src = Path::new(archive_path);
    if !src.is_file() {
        return Err(format!("Archive “{archive_path}” does not exist."));
    }
    let archive_modified_ms = fs::metadata(src)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0);

    let lower = archive_path.to_ascii_lowercase();
    let mut raw_entries: Vec<(String, bool, f64)> = Vec::new();

    if lower.ends_with(".zip") || lower.ends_with(".3mf") {
        let file = File::open(src).map_err(|e| format!("Could not open archive: {e}"))?;
        let mut archive =
            ZipArchive::new(file).map_err(|e| format!("Invalid ZIP/3MF archive: {e}"))?;
        for i in 0..archive.len() {
            if let Ok(entry) = archive.by_index(i) {
                raw_entries.push((
                    normalize_rel_entry(entry.name()),
                    entry.is_dir(),
                    if entry.is_dir() { 0.0 } else { entry.size() as f64 },
                ));
            }
        }
    } else if lower.ends_with(".7z") {
        let reader = sevenz_rust::SevenZReader::open(src, sevenz_rust::Password::empty())
            .map_err(|e| format!("Invalid 7z archive: {e}"))?;
        for entry in &reader.archive().files {
            raw_entries.push((
                normalize_rel_entry(entry.name()),
                entry.is_directory(),
                if entry.is_directory() {
                    0.0
                } else {
                    entry.size() as f64
                },
            ));
        }
    } else if is_tar_archive(&lower) {
        raw_entries = list_tar_entries_raw(src, &lower)?;
    } else if lower.ends_with(".rar") {
        raw_entries = list_rar_entries_raw(src)?;
    } else {
        return Err(
            "Virtual directory browsing is supported for .zip, .7z, .3mf, .tar.*, and .rar archives."
                .to_owned(),
        );
    }

    let prefix = normalize_rel_entry(inner_dir);
    let prefix_slash = if prefix.is_empty() {
        String::new()
    } else {
        format!("{prefix}/")
    };

    let mut children: BTreeMap<String, (bool, f64)> = BTreeMap::new();
    for (norm, is_dir, size) in raw_entries {
        if norm.is_empty() {
            continue;
        }
        let rest = if prefix.is_empty() {
            norm.as_str()
        } else if let Some(stripped) = norm.strip_prefix(&prefix_slash) {
            stripped
        } else {
            continue;
        };
        if rest.is_empty() {
            continue;
        }

        if let Some(slash) = rest.find('/') {
            let child_name = &rest[..slash];
            if !child_name.is_empty() {
                children.insert(child_name.to_owned(), (true, 0.0));
            }
        } else if is_dir {
            children.insert(rest.to_owned(), (true, 0.0));
        } else {
            children.entry(rest.to_owned()).or_insert((false, size));
        }
    }

    let current_virtual = if prefix.is_empty() {
        format!("archive://{archive_path}")
    } else {
        format!("archive://{archive_path}|{prefix}")
    };

    let entries = children
        .into_iter()
        .map(|(name, (is_dir, size))| {
            let rel = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };
            let ext = if is_dir {
                String::new()
            } else {
                Path::new(&name)
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_ascii_lowercase())
                    .unwrap_or_default()
            };
            FileEntry {
                name,
                path: format!("archive://{archive_path}|{rel}"),
                is_dir,
                is_hidden: false,
                size,
                modified_ms: archive_modified_ms,
                kind: crate::ops::classify_kind(is_dir, &ext),
                extension: ext,
            }
        })
        .collect();

    Ok(DirListing {
        path: current_virtual,
        entries,
    })
}

fn match_selected_target(entry_norm: &str, targets: &[String]) -> Option<(String, String)> {
    for target in targets {
        if entry_norm == target {
            let file_or_dir_name = target.rsplit('/').next().unwrap_or(target).to_owned();
            return Some((file_or_dir_name.clone(), file_or_dir_name));
        }
        let target_slash = format!("{target}/");
        if let Some(rest) = entry_norm.strip_prefix(&target_slash) {
            let folder_name = target.rsplit('/').next().unwrap_or(target);
            let rel_out = if rest.is_empty() {
                folder_name.to_owned()
            } else {
                format!("{folder_name}/{rest}")
            };
            return Some((folder_name.to_owned(), rel_out));
        }
    }
    None
}

fn extract_tar_entries_selective<R: Read>(
    reader: R,
    targets: &[String],
    dest: &Path,
    push_top: &mut impl FnMut(&str),
) -> Result<(), String> {
    let mut archive = tar::Archive::new(reader);
    let entries = archive
        .entries()
        .map_err(|e| format!("Could not read TAR entries: {e}"))?;
    for entry_res in entries {
        let mut entry = entry_res.map_err(|e| format!("Invalid TAR entry: {e}"))?;
        let rel = entry
            .path()
            .map_err(|e| format!("Invalid TAR path: {e}"))?
            .into_owned();
        let entry_norm = normalize_rel_entry(&rel.to_string_lossy());
        if entry_norm.is_empty() {
            continue;
        }
        let Some((top_name, rel_out)) = match_selected_target(&entry_norm, targets) else {
            continue;
        };
        let out_path = safe_join(dest, Path::new(&rel_out))?;
        if entry.header().entry_type().is_dir() {
            fs::create_dir_all(&out_path)
                .map_err(|e| format!("Could not create directory: {e}"))?;
        } else if entry.header().entry_type().is_file() {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Could not create parent directory: {e}"))?;
            }
            let mut out_file =
                File::create(&out_path).map_err(|e| format!("Could not write file: {e}"))?;
            io::copy(&mut entry, &mut out_file)
                .map_err(|e| format!("Could not extract file: {e}"))?;
        }
        push_top(&top_name);
    }
    Ok(())
}

fn extract_rar_entries_selective(
    src: &Path,
    targets: &[String],
    dest: &Path,
    push_top: &mut impl FnMut(&str),
) -> Result<(), String> {
    let tf_out = run_system_tar_output(&[std::ffi::OsStr::new("-tf"), src.as_os_str()])?;
    let tf_text = String::from_utf8_lossy(&tf_out);
    let mut matched_members: Vec<(String, String, String, bool)> = Vec::new();
    for raw_line in tf_text.lines() {
        let raw_name = raw_line.trim_end_matches('\r');
        if raw_name.is_empty() {
            continue;
        }
        let entry_norm = normalize_rel_entry(raw_name);
        if entry_norm.is_empty() {
            continue;
        }
        if let Some((top_name, rel_out)) = match_selected_target(&entry_norm, targets) {
            matched_members.push((
                raw_name.to_owned(),
                top_name,
                rel_out,
                raw_name.ends_with('/'),
            ));
        }
    }
    if matched_members.is_empty() {
        return Ok(());
    }

    let stamp = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let stage = std::env::temp_dir().join(format!("velofiles_rar_sel_{stamp}"));
    fs::create_dir_all(&stage)
        .map_err(|e| format!("Could not create temp extraction folder: {e}"))?;

    let mut args: Vec<std::ffi::OsString> = vec![
        "-xf".into(),
        src.as_os_str().to_os_string(),
        "-C".into(),
        stage.as_os_str().to_os_string(),
    ];
    for (raw_name, _, _, _) in &matched_members {
        args.push(raw_name.into());
    }
    let arg_refs: Vec<&std::ffi::OsStr> = args.iter().map(|s| s.as_os_str()).collect();
    let res = run_system_tar_output(&arg_refs).and_then(|_| {
        for (raw_name, top_name, rel_out, is_dir) in &matched_members {
            let staged_rel = normalize_rel_entry(raw_name);
            let staged_path = safe_join(&stage, Path::new(&staged_rel))?;
            let out_path = safe_join(dest, Path::new(rel_out))?;
            if *is_dir || staged_path.is_dir() {
                fs::create_dir_all(&out_path)
                    .map_err(|e| format!("Could not create directory: {e}"))?;
                push_top(top_name);
            } else if staged_path.is_file() {
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Could not create parent directory: {e}"))?;
                }
                fs::copy(&staged_path, &out_path)
                    .map_err(|e| format!("Could not copy extracted RAR file: {e}"))?;
                push_top(top_name);
            }
        }
        Ok(())
    });

    let _ = fs::remove_dir_all(&stage);
    res
}

/// Extracts specific inner file or folder paths from `.zip`, `.3mf`, `.7z`, `.tar.*`, or `.rar` into `dest_dir`,
/// returning the top-level created paths inside `dest_dir`.
pub fn extract_archive_entries(
    archive_path: &str,
    entry_paths: &[String],
    dest_dir: &str,
) -> Result<Vec<String>, String> {
    let src = Path::new(archive_path);
    if !src.is_file() {
        return Err(format!("Archive “{archive_path}” does not exist."));
    }
    let dest = Path::new(dest_dir);
    if !dest.is_dir() {
        return Err(format!("Destination “{dest_dir}” is not a directory."));
    }

    let targets: Vec<String> = entry_paths
        .iter()
        .map(|s| normalize_rel_entry(s))
        .filter(|s| !s.is_empty())
        .collect();
    if targets.is_empty() {
        return Err("No archive entries specified for extraction.".to_owned());
    }

    let lower = archive_path.to_ascii_lowercase();
    let mut created_top: Vec<String> = Vec::new();
    let mut seen_top: HashSet<String> = HashSet::new();
    let mut push_top = |top_name: &str| {
        let top_path = dest.join(top_name);
        let key = top_path.to_string_lossy().to_ascii_lowercase();
        if seen_top.insert(key) {
            created_top.push(top_path.to_string_lossy().into_owned());
        }
    };

    if lower.ends_with(".zip") || lower.ends_with(".3mf") {
        let file = File::open(src).map_err(|e| format!("Could not open archive: {e}"))?;
        let mut archive =
            ZipArchive::new(file).map_err(|e| format!("Invalid ZIP/3MF archive: {e}"))?;
        for i in 0..archive.len() {
            let mut entry = archive
                .by_index(i)
                .map_err(|e| format!("Could not read ZIP entry: {e}"))?;
            let entry_norm = normalize_rel_entry(entry.name());
            if entry_norm.is_empty() {
                continue;
            }
            let Some((top_name, rel_out)) = match_selected_target(&entry_norm, &targets) else {
                continue;
            };
            let out_path = safe_join(dest, Path::new(&rel_out))?;
            if entry.is_dir() {
                fs::create_dir_all(&out_path)
                    .map_err(|e| format!("Could not create directory: {e}"))?;
            } else {
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Could not create parent directory: {e}"))?;
                }
                let mut out_file =
                    File::create(&out_path).map_err(|e| format!("Could not write file: {e}"))?;
                io::copy(&mut entry, &mut out_file)
                    .map_err(|e| format!("Could not extract file: {e}"))?;
            }
            push_top(&top_name);
        }
    } else if lower.ends_with(".7z") {
        let mut reader = sevenz_rust::SevenZReader::open(src, sevenz_rust::Password::empty())
            .map_err(|e| format!("Invalid 7z archive: {e}"))?;
        let mut op_err: Option<String> = None;
        let res = reader.for_each_entries(|entry, entry_reader| {
            let entry_norm = normalize_rel_entry(entry.name());
            if entry_norm.is_empty() {
                return Ok(true);
            }
            let Some((top_name, rel_out)) = match_selected_target(&entry_norm, &targets) else {
                return Ok(true);
            };
            let out_path = match safe_join(dest, Path::new(&rel_out)) {
                Ok(p) => p,
                Err(msg) => {
                    op_err = Some(msg);
                    return Ok(false);
                }
            };
            if entry.is_directory() {
                if let Err(e) = fs::create_dir_all(&out_path) {
                    op_err = Some(format!("Could not create directory: {e}"));
                    return Ok(false);
                }
            } else {
                if let Some(parent) = out_path.parent()
                    && let Err(e) = fs::create_dir_all(parent)
                {
                    op_err = Some(format!("Could not create parent directory: {e}"));
                    return Ok(false);
                }
                let mut out_file = match File::create(&out_path) {
                    Ok(f) => f,
                    Err(e) => {
                        op_err = Some(format!("Could not write file: {e}"));
                        return Ok(false);
                    }
                };
                if let Err(e) = io::copy(entry_reader, &mut out_file) {
                    op_err = Some(format!("Could not extract file: {e}"));
                    return Ok(false);
                }
            }
            push_top(&top_name);
            Ok(true)
        });
        if let Some(err) = op_err {
            return Err(err);
        }
        res.map_err(|e| format!("Could not extract 7z entry: {e}"))?;
    } else if lower.ends_with(".tar") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR archive: {e}"))?;
        extract_tar_entries_selective(BufReader::new(file), &targets, dest, &mut push_top)?;
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.GZ archive: {e}"))?;
        extract_tar_entries_selective(
            GzDecoder::new(BufReader::new(file)),
            &targets,
            dest,
            &mut push_top,
        )?;
    } else if lower.ends_with(".tar.bz2") || lower.ends_with(".tbz2") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.BZ2 archive: {e}"))?;
        extract_tar_entries_selective(
            bzip2_rs::DecoderReader::new(BufReader::new(file)),
            &targets,
            dest,
            &mut push_top,
        )?;
    } else if lower.ends_with(".tar.xz") || lower.ends_with(".txz") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.XZ archive: {e}"))?;
        let mut reader = BufReader::new(file);
        let mut decoded = Vec::new();
        lzma_rs::xz_decompress(&mut reader, &mut decoded)
            .map_err(|e| format!("Could not decompress TAR.XZ archive: {e}"))?;
        extract_tar_entries_selective(io::Cursor::new(decoded), &targets, dest, &mut push_top)?;
    } else if lower.ends_with(".tar.zst") || lower.ends_with(".tzst") {
        let file = File::open(src).map_err(|e| format!("Could not open TAR.ZST archive: {e}"))?;
        let decoder = ruzstd::StreamingDecoder::new(BufReader::new(file))
            .map_err(|e| format!("Could not open ZST stream: {e}"))?;
        extract_tar_entries_selective(decoder, &targets, dest, &mut push_top)?;
    } else if lower.ends_with(".rar") {
        extract_rar_entries_selective(src, &targets, dest, &mut push_top)?;
    } else {
        return Err(
            "Selective extraction is supported for .zip, .7z, .3mf, .tar.*, and .rar archives."
                .to_owned(),
        );
    }

    if created_top.is_empty() {
        return Err("None of the selected entries were found in the archive.".to_owned());
    }
    Ok(created_top)
}
