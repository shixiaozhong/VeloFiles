//! Sign a clean staging directory using an external base64 Ed25519 seed file.
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signer, SigningKey};
use std::{env, fs, path::PathBuf};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dir = PathBuf::from(
        env::args_os()
            .nth(1)
            .ok_or("Missing plugin staging directory")?,
    )
    .canonicalize()?;
    let seed = PathBuf::from(
        env::var_os("VELOFILES_PLUGIN_KEY_FILE").ok_or("Missing VELOFILES_PLUGIN_KEY_FILE")?,
    )
    .canonicalize()?;
    if seed.starts_with(&dir) || !dir.join("plugin.json").is_file() {
        return Err("Invalid staging directory or signing key location".into());
    }
    let bytes: [u8; 32] = STANDARD
        .decode(fs::read_to_string(seed)?.trim())?
        .try_into()
        .map_err(|_| "Expected a 32-byte Ed25519 seed")?;
    let key = SigningKey::from_bytes(&bytes);
    let signature = key.sign(&plugin_host::signing_payload(&dir)?);
    let public = STANDARD.encode(key.verifying_key().to_bytes());
    let envelope =
        serde_json::json!({"key":public, "signature":STANDARD.encode(signature.to_bytes())});
    fs::write(dir.join("plugin.sig"), serde_json::to_vec(&envelope)?)?;
    println!("Plugin public key {public}");
    Ok(())
}
