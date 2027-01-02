// One independent release identity for the client, helper and Inno hook.
fn main() {
    println!("cargo:rerun-if-changed=service-release.txt");
    let release = include_str!("service-release.txt").trim();
    let (version, build) = release
        .split_once('/')
        .expect("expected major.minor.patch/build");
    assert_eq!(version.split('.').count(), 3);
    for part in version.split('.') {
        assert_eq!(part.parse::<u32>().unwrap().to_string(), part);
    }
    let revision = build.parse::<u32>().expect("invalid service build");
    assert!(revision > 0 && build == revision.to_string());
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    std::fs::write(
        out.join("service_release.rs"),
        format!(
            "pub const BUNDLED_SERVICE_VERSION: &str = {version:?};\n\
         pub const BUNDLED_SERVICE_BUILD: u32 = {revision};\n\
         pub const SERVICE_RELEASE: &str = {release:?};\n"
        ),
    )
    .unwrap();
}
