//! Official plugin signing and verification. Never pass a seed on the command line.
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signer, SigningKey};
use std::{env, fs, io, path::PathBuf};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args_os().skip(1);
    let first = args.next().ok_or("Missing command or staging directory")?;
    if first == "--catalog" {
        println!("{}", plugin_host::BUNDLED_CATALOG);
        return Ok(());
    }
    if first == "--verify" {
        let archive = PathBuf::from(args.next().ok_or("Missing archive")?);
        let manifest = fs::read_to_string(args.next().ok_or("Missing source manifest")?)?;
        plugin_host::verify_official_archive(&archive, &manifest)?;
        return Ok(());
    }
    let public_only = first == "--public-key";
    let stdin = public_only || first == "--stdin";
    let mut seed = String::new();
    if stdin {
        io::stdin().read_line(&mut seed)?;
    } else {
        let path = PathBuf::from(
            env::var_os("VELOFILES_PLUGIN_KEY_FILE").ok_or("Missing VELOFILES_PLUGIN_KEY_FILE")?,
        )
        .canonicalize()?;
        if path.starts_with(PathBuf::from(&first).canonicalize()?) {
            return Err("Signing key inside staging directory".into());
        }
        seed = fs::read_to_string(path)?;
    }
    let bytes: [u8; 32] = STANDARD
        .decode(seed.trim())
        .map_err(|_| "Invalid signing seed encoding")?
        .try_into()
        .map_err(|_| "Expected a 32-byte Ed25519 seed")?;
    let key = SigningKey::from_bytes(&bytes);
    let public = STANDARD.encode(key.verifying_key().to_bytes());
    if public_only {
        println!("{public}");
        return Ok(());
    }
    let dir = PathBuf::from(if stdin {
        args.next().ok_or("Missing staging directory")?
    } else {
        first
    })
    .canonicalize()?;
    if !dir.join("plugin.json").is_file() || dir.join(".vf-approved").exists() {
        return Err("Expected a clean plugin staging directory".into());
    }
    let signature = key.sign(&plugin_host::signing_payload(&dir)?);
    let envelope =
        serde_json::json!({"key":public, "signature":STANDARD.encode(signature.to_bytes())});
    fs::write(dir.join("plugin.sig"), serde_json::to_vec(&envelope)?)?;
    Ok(())
}
