fn main() {
    use std::io::Read;
    let dll = std::path::Path::new("binaries/libmpv-2.dll");
    // Ensure build.rs re-runs on every build so archive extractors (7z/tar)
    // preserving old modification timestamps (mtime) when unpacking libmpv-2.dll
    // never leave a stale LMPV_PACKAGED_MPV_HASH in the compiled binary.
    println!("cargo:rerun-if-changed=binaries/libmpv-2.dll");
    println!("cargo:rerun-if-changed=../scripts/animejanai-dependencies.json");
    println!("cargo:rerun-if-env-changed=LMPV_FORCE_MPV_HASH_RECALC");
    // Non-existent virtual marker forces Cargo to recompute the libmpv-2.dll hash
    // on every pass (~90 ms for 122 MB via BLAKE3), preventing any mtime desync.
    println!("cargo:rerun-if-changed=binaries/.always-rehash-libmpv");
    let hash = if dll.is_file() {
        let mut file = std::fs::File::open(dll).expect("Read packaged libmpv");
        let mut hasher = blake3::Hasher::new();
        let mut buffer = [0u8; 256 * 1024];
        loop {
            let n = file.read(&mut buffer).expect("Hash packaged libmpv");
            if n == 0 {
                break;
            }
            hasher.update(&buffer[..n]);
        }
        hasher.finalize().to_hex().to_string()
    } else {
        "unavailable".to_owned()
    };
    println!("cargo:rustc-env=LMPV_PACKAGED_MPV_HASH={hash}");
    tauri_build::build()
}
