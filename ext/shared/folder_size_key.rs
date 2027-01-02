// Wire format shared by the index service and the caller's size cache. Send
// invalidation keys only, never other users' filenames or directory totals.
// A collision merely evicts an extra cache entry. Never use these as cache IDs.
pub fn change_key(path: &str) -> String {
    let mut hash = 0xcbf29ce484222325u64;
    for byte in path
        .trim_end_matches(['\\', '/'])
        .replace('/', "\\")
        .to_lowercase()
        .bytes()
    {
        hash = (hash ^ byte as u64).wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}
