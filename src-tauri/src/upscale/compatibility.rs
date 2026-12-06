//! Provenance of installed runtimes and compiled caches. Unknown is never ready.
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::UNIX_EPOCH,
};

static RUNTIME_USED: AtomicBool = AtomicBool::new(false);
pub fn mark_runtime_used() {
    RUNTIME_USED.store(true, Ordering::SeqCst);
}
pub fn runtime_used() -> bool {
    RUNTIME_USED.load(Ordering::SeqCst)
}

fn native_hash(root: &Path) -> Result<String, String> {
    super::verification_cache::fingerprint(root, &root.join("libmpv-2.dll"))
        .map(|(_, hash)| hash)
}

pub fn native_matches_package(root: &Path) -> bool {
    native_hash(root).is_ok_and(|hash| hash == env!("LMPV_PACKAGED_MPV_HASH"))
}

fn backend_key(backend: &str) -> Result<&'static str, String> {
    if backend.eq_ignore_ascii_case("TensorRT") {
        Ok("tensorrt")
    } else if backend.eq_ignore_ascii_case("DirectML") {
        Ok("directml")
    } else {
        Err("Unknown inference backend".into())
    }
}
fn runtime_path(root: &Path, backend: &str) -> Result<PathBuf, String> {
    Ok(root
        .join("inference")
        .join(format!("lmpv-{}.json", backend_key(backend)?)))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct RuntimeStamp {
    schema: u32,
    contract: String,
    native: String,
    files: BTreeMap<String, String>,
}

fn file_fingerprint(root: &Path, path: &Path) -> Result<String, String> {
    let (size, hash) = super::verification_cache::fingerprint(root, path)?;
    Ok(format!("{size}:{hash}"))
}

pub(super) fn required_runtime_files(backend: &str) -> Result<&'static [&'static str], String> {
    Ok(if backend_key(backend)? == "tensorrt" {
        &[
            "aji.dll",
            "aji_trt.dll",
            "nvinfer_11.dll",
            "nvinfer_plugin_11.dll",
            "nvonnxparser_11.dll",
            "cudart64_13.dll",
            "trtexec.exe",
            "l-mpv_convert_fp16.exe",
        ]
    } else {
        &["aji.dll", "aji_dml.dll", "onnxruntime.dll", "DirectML.dll"]
    })
}

fn current_runtime(root: &Path, backend: &str) -> Result<RuntimeStamp, String> {
    let required = required_runtime_files(backend)?;
    let dir = root.join("inference");
    let mut files = BTreeMap::new();
    for name in required {
        if name.ends_with(".dll") && root.join(name).is_file() {
            return Err("Legacy runtime DLL in executable directory".into());
        }
        let path = dir.join(name);
        files.insert((*name).to_owned(), file_fingerprint(root, &path)?);
    }
    if backend_key(backend)? == "tensorrt" {
        for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with("nvinfer_builder_resource_") && name.ends_with(".dll") {
                files.insert(name, file_fingerprint(root, &entry.path())?);
            }
        }
        if !files
            .keys()
            .any(|name| name.starts_with("nvinfer_builder_resource_"))
        {
            return Err("Missing TensorRT builder".into());
        }
    }
    Ok(RuntimeStamp {
        schema: 3,
        contract: blake3::hash(include_bytes!(
            "../../../scripts/animejanai-dependencies.json"
        ))
        .to_hex()
        .to_string(),
        native: native_hash(root)?,
        files,
    })
}

/// Checks whether `inference/` contains the TensorRT architectural builder for the given SM (or universal `ptx`).
pub fn runtime_supports_gpu_sm(root: &Path, sm_arch: &str) -> bool {
    let trimmed = sm_arch.trim();
    if trimmed.is_empty() {
        return true;
    }
    let dir = root.join("inference");
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with("nvinfer_builder_resource_") && name.ends_with(".dll") {
                let rest = &name["nvinfer_builder_resource_".len()..name.len() - ".dll".len()];
                if (rest == trimmed
                    || rest.starts_with(&format!("{trimmed}_"))
                    || rest == "ptx"
                    || rest.starts_with("ptx_"))
                    && entry.metadata().map(|m| m.is_file() && m.len() > 0).unwrap_or(false)
                {
                    return true;
                }
            }
        }
    }
    false
}
fn read_record<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}
fn write_record(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    crate::commands::write_atomic(path, &bytes, false)
}
pub fn runtime_current(root: &Path, backend: &str) -> bool {
    let Ok(path) = runtime_path(root, backend) else {
        return false;
    };
    let Some(saved) = read_record::<RuntimeStamp>(&path) else {
        return false;
    };
    let Ok(current) = current_runtime(root, backend) else {
        return false;
    };
    if saved == current {
        return true;
    }
    // If the player updated together with libmpv-2.dll (native_matches_package(root) == true),
    // while all runtime DLLs (files) and stamp schema match what is recorded in lmpv-*.json,
    // automatically rebind the stamp to the new libmpv-2.dll so the user is not forced
    // to re-download 660 MB of TensorRT / DirectML when they already match the contract.
    if saved.schema == current.schema
        && saved.contract == current.contract
        && saved.files == current.files
        && native_matches_package(root)
    {
        let _ = write_record(&path, &current);
        return true;
    }
    false
}
pub fn invalidate_runtime(root: &Path, backend: &str) -> Result<(), String> {
    let path = runtime_path(root, backend)?;
    if path.exists() {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}
pub fn record_runtime(root: &Path, backend: &str) -> Result<(), String> {
    write_record(
        &runtime_path(root, backend)?,
        &current_runtime(root, backend)?,
    )
}
pub fn ensure_runtime(backend: &str) -> Result<(), String> {
    let root = super::config::get_app_root_dir();
    let gpu = super::hardware::detect_system_gpu();
    ensure_runtime_for_gpu(&root, backend, &gpu)
}

pub fn ensure_runtime_for_gpu(
    root: &Path,
    backend: &str,
    gpu: &super::types::GpuHardwareInfo,
) -> Result<(), String> {
    if !native_matches_package(root) {
        return Err("UPSCALE_PLAYER_UPDATE".into());
    }
    if !runtime_current(root, backend) {
        return Err(format!("UPSCALE_RUNTIME_UPDATE:{backend}"));
    }
    if backend.eq_ignore_ascii_case("TensorRT")
        && gpu.supports_tensorrt
        && !runtime_supports_gpu_sm(root, &gpu.sm_architecture)
    {
        return Err("UPSCALE_RUNTIME_UPDATE:TensorRT".into());
    }
    Ok(())
}

#[cfg(test)]
use super::archive_integrity::sha256_bytes;
pub use super::archive_integrity::sha256_file;

pub fn verify_download_contract(value: &serde_json::Value) -> Result<(), String> {
    let pins: serde_json::Value = serde_json::from_str(include_str!(
        "../../../scripts/animejanai-dependencies.json"
    ))
    .map_err(|e| e.to_string())?;
    for field in ["animejanai", "aji", "tensorrt"] {
        if value[field].as_str() != pins[field].as_str() {
            return Err("UPSCALE_DOWNLOAD_MISMATCH".into());
        }
    }
    let expected = format!(
        "https://github.com/the-database/mpv-winbuild/releases/download/{}/{}",
        pins["mpv_release"].as_str().unwrap_or(""),
        pins["mpv_asset"].as_str().unwrap_or("")
    );
    if value["libmpv"].as_str() != Some(expected.as_str()) {
        return Err("UPSCALE_DOWNLOAD_MISMATCH".into());
    }
    validate_contract_archives(value)
}

fn validate_contract_archives(value: &serde_json::Value) -> Result<(), String> {
    if value.get("archives").is_none() {
        return Err("UPSCALE_DOWNLOAD_MISMATCH".into());
    }
    if let Some(archives) = value.get("archives") {
        let Some(map) = archives.as_object() else {
            return Err("UPSCALE_DOWNLOAD_MISMATCH".into());
        };
        if map.is_empty() {
            return Err("UPSCALE_DOWNLOAD_MISMATCH".into());
        }
        for (_, entry) in map {
            let declared: Vec<_> = ["sha256", "blake3"]
                .iter()
                .filter_map(|name| entry.get(*name))
                .collect();
            let valid_hash = !declared.is_empty()
                && declared.iter().all(|value| {
                    value.as_str().is_some_and(|h| {
                        h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit())
                    })
                });
            if !valid_hash {
                return Err("UPSCALE_DOWNLOAD_MISMATCH".into());
            }
        }
    }
    Ok(())
}

/// Verifies file size and cryptographic hash (SHA-256 / BLAKE3) of a downloaded archive against `dependency-sources.json`.
pub fn verify_downloaded_archive(
    contract: &serde_json::Value,
    archive_name: &str,
    archive_path: &Path,
) -> Result<(), String> {
    let meta = fs::metadata(archive_path)
        .map_err(|e| format!("Не найден скачанный архив {}: {}", archive_name, e))?;
    if !meta.is_file() || meta.len() == 0 {
        return Err(format!("Скачанный архив {} пуст или поврежден", archive_name));
    }

    if let Some(archives) = contract.get("archives").and_then(|a| a.as_object()) {
        let entry = archives
            .get(archive_name)
            .ok_or_else(|| format!("UPSCALE_ARCHIVE_UNVERIFIED:{archive_name}"))?;

        if let Some(expected_size) = entry.get("size").and_then(|v| v.as_u64()) {
            if expected_size > 0 && meta.len() != expected_size {
                return Err(format!(
                    "UPSCALE_ARCHIVE_SIZE_MISMATCH:{archive_name} (ожидалось {expected_size}, получено {})",
                    meta.len()
                ));
            }
        }

        if let Some(expected_sha256) = entry.get("sha256").and_then(|v| v.as_str()) {
            let actual_sha256 = sha256_file(archive_path)?;
            if !actual_sha256.eq_ignore_ascii_case(expected_sha256.trim()) {
                return Err(format!("UPSCALE_ARCHIVE_HASH_MISMATCH:{archive_name}"));
            }
        }

        if let Some(expected_blake3) = entry.get("blake3").and_then(|v| v.as_str()) {
            let actual_blake3 = super::verification_cache::hash_uncached(archive_path)?;
            if !actual_blake3.eq_ignore_ascii_case(expected_blake3.trim()) {
                return Err(format!("UPSCALE_ARCHIVE_HASH_MISMATCH:{archive_name}"));
            }
        }

        if entry.get("sha256").and_then(|v| v.as_str()).is_some()
            || entry.get("blake3").and_then(|v| v.as_str()).is_some()
        {
            return Ok(());
        }
    }

    Err(format!("UPSCALE_ARCHIVE_UNVERIFIED:{archive_name}"))
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct ModelContext {
    runtime: RuntimeStamp,
    model: String,
    gpu: String,
}
fn context(root: &Path, model: &Path, gpu: &str) -> Result<ModelContext, String> {
    if !runtime_current(root, "TensorRT") {
        return Err("UPSCALE_RUNTIME_UPDATE:TensorRT".into());
    }
    Ok(ModelContext {
        runtime: current_runtime(root, "TensorRT")?,
        model: file_fingerprint(root, model)?,
        gpu: gpu.to_owned(),
    })
}
fn model_record(model: &Path) -> PathBuf {
    model.with_extension("lmpv-cache.json")
}
/// Compares the TensorRT runtime that compiled the model's `.engine` against the current runtime:
/// TensorRT cores (`nvinfer_11.dll`, `nvinfer_plugin_11.dll`, `cudart64_13.dll`, `trtexec.exe`
/// and architectural builders `nvinfer_builder_resource_*`)
/// must match byte-for-byte, whereas updating wrapper DLLs `libmpv-2.dll`, `aji.dll`, `aji_trt.dll` or `contract`
/// with unchanged TensorRT 11 does not invalidate a compiled `.engine`.
fn model_runtime_compatible(saved: &RuntimeStamp, current: &RuntimeStamp) -> bool {
    if saved.schema != current.schema {
        return false;
    }
    let is_core_trt_file = |name: &str| -> bool {
        name == "nvinfer_11.dll"
            || name == "nvinfer_plugin_11.dll"
            || name == "cudart64_13.dll"
            || name == "trtexec.exe"
            || name.starts_with("nvinfer_builder_resource_")
    };
    for (name, cur_fp) in &current.files {
        if is_core_trt_file(name) && saved.files.get(name) != Some(cur_fp) {
            return false;
        }
    }
    for (name, sav_fp) in &saved.files {
        if is_core_trt_file(name) && current.files.get(name) != Some(sav_fp) {
            return false;
        }
    }
    true
}

pub fn model_current(root: &Path, model: &Path, gpu: &str) -> bool {
    let Ok(current) = context(root, model, gpu) else {
        return false;
    };
    let path = model_record(model);
    let Some(saved) = read_record::<ModelContext>(&path) else {
        return false;
    };
    if saved == current {
        return true;
    }
    if saved.model == current.model
        && saved.gpu == current.gpu
        && model_runtime_compatible(&saved.runtime, &current.runtime)
    {
        // Automatically update the model cache stamp for the new aji/libmpv bridge
        // since the TensorRT compiler and ONNX model themselves did not change.
        let _ = write_record(&path, &current);
        return true;
    }
    false
}
pub fn record_model(root: &Path, model: &Path, gpu: &str) -> Result<(), String> {
    write_record(&model_record(model), &context(root, model, gpu)?)
}
pub fn model_context_token(root: &Path, model: &Path, gpu: &str) -> Result<String, String> {
    Ok(
        blake3::hash(&serde_json::to_vec(&context(root, model, gpu)?).map_err(|e| e.to_string())?)
            .to_hex()
            .to_string(),
    )
}
pub fn gpu_key(gpu: &super::types::GpuHardwareInfo) -> String {
    format!(
        "{}:{}:{}:{}",
        gpu.vendor_id, gpu.device_id, gpu.name, gpu.sm_architecture
    )
}

/// Prepares upscaling activation with a provided model list (without calling back into `config::scan_onnx_models_internal`).
pub fn prepare_activation_with_models(
    root: &Path,
    backend: &str,
    slot: u32,
    models: &[super::types::ModelFileItem],
    gpu: &super::types::GpuHardwareInfo,
) -> Result<(), String> {
    ensure_runtime_for_gpu(root, backend, gpu)?;
    if backend.eq_ignore_ascii_case("TensorRT") {
        if let Some(model) = models.iter().find(|m| m.slot == slot) {
            if model.engine_outdated {
                return Err("UPSCALE_MODEL_REBUILD".into());
            }
            // With no prior cache, aji may build one at runtime. Bind its provenance
            // before activation, but never bless an existing unverified engine.
            if !model.has_engine_1080p {
                record_model(root, Path::new(&model.full_path), &gpu_key(gpu))?;
            }
        }
    }
    Ok(())
}

/// Maximum number of retained archive generations in `_stale`.
pub const MAX_STALE_GENERATIONS: usize = 2;
/// Maximum total size of a single `_stale` directory (512 MB).
pub const MAX_STALE_BYTES: u64 = 512 * 1024 * 1024;

fn dir_total_bytes(path: &Path) -> u64 {
    let Ok(meta) = fs::metadata(path) else {
        return 0;
    };
    if meta.is_file() {
        return meta.len();
    }
    let mut total = 0u64;
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            total = total.saturating_add(dir_total_bytes(&entry.path()));
        }
    }
    total
}

/// Caps the `_stale` directory by generation count (`max_generations`) and total size (`max_total_bytes`).
pub fn prune_stale_archives(stale_root: &Path, max_generations: usize, max_total_bytes: u64) {
    let Ok(entries) = fs::read_dir(stale_root) else {
        return;
    };
    let mut snapshots: Vec<(PathBuf, u128, String, u64)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let modified = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let size = dir_total_bytes(&path);
        snapshots.push((path, modified, name, size));
    }

    // Sort from newest to oldest
    snapshots.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.2.cmp(&a.2)));

    let mut kept_count = 0usize;
    let mut kept_bytes = 0u64;
    for (path, _, _, size) in snapshots {
        let within_count = kept_count < max_generations;
        let within_bytes = kept_bytes.saturating_add(size) <= max_total_bytes;
        if within_count && within_bytes {
            kept_count += 1;
            kept_bytes = kept_bytes.saturating_add(size);
        } else if path.is_dir() {
            let _ = fs::remove_dir_all(&path);
        } else {
            let _ = fs::remove_file(&path);
        }
    }
}

/// Cleans all `_stale` directories (`models/onnx/_stale` and `inference/_stale`) during maintenance.
pub fn prune_all_stale_dirs(root: &Path) {
    prune_stale_archives(
        &root.join("models").join("onnx").join("_stale"),
        MAX_STALE_GENERATIONS,
        MAX_STALE_BYTES,
    );
    prune_stale_archives(
        &root.join("inference").join("_stale"),
        MAX_STALE_GENERATIONS,
        MAX_STALE_BYTES,
    );
}

/// Called only by the explicit rebuild action. ONNX files are never moved.
pub fn archive_model_cache(model: &Path) -> Result<(), String> {
    let dir = model.parent().ok_or("Missing model directory")?;
    let stem = model
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("Invalid model name")?;
    let prefix = format!("aji-{:08x}.", super::config::crc32_ieee(stem.as_bytes()));
    let stale_root = dir.join("_stale");
    let archive = stale_root.join(
        std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos()
            .to_string(),
    );
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().to_string();
        if entry.file_type().map_err(|e| e.to_string())?.is_file()
            && ((name.starts_with(&prefix) && name.ends_with(".engine"))
                || name == format!("{stem}.timing.cache")
                || entry.path() == model_record(model))
        {
            fs::create_dir_all(&archive).map_err(|e| e.to_string())?;
            fs::rename(entry.path(), archive.join(entry.file_name())).map_err(|e| e.to_string())?;
        }
    }
    prune_stale_archives(&stale_root, MAX_STALE_GENERATIONS, MAX_STALE_BYTES);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "lmpv-compat-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            fs::create_dir_all(root.join("inference")).unwrap();
            fs::create_dir_all(root.join("models")).unwrap();
            fs::write(root.join("libmpv-2.dll"), b"mpv-current").unwrap();
            for name in [
                "aji.dll",
                "aji_dml.dll",
                "aji_trt.dll",
                "onnxruntime.dll",
                "DirectML.dll",
                "nvinfer_11.dll",
                "nvinfer_plugin_11.dll",
                "nvonnxparser_11.dll",
                "cudart64_13.dll",
                "trtexec.exe",
                "l-mpv_convert_fp16.exe",
                "nvinfer_builder_resource_sm120.dll",
            ] {
                fs::write(root.join("inference").join(name), name.as_bytes()).unwrap();
            }
            Self(root)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    #[test]
    fn legacy_runtime_is_unknown_then_dll_update_invalidates_both_backends() {
        let f = Fixture::new();
        assert!(!runtime_current(&f.0, "DirectML"));
        record_runtime(&f.0, "DirectML").unwrap();
        record_runtime(&f.0, "TensorRT").unwrap();
        assert!(runtime_current(&f.0, "DirectML"));
        assert!(runtime_current(&f.0, "TensorRT"));
        fs::write(f.0.join("libmpv-2.dll"), b"different mpv build").unwrap();
        assert!(!runtime_current(&f.0, "DirectML"));
        assert!(!runtime_current(&f.0, "TensorRT"));
    }

    #[test]
    fn retained_trt_auxiliary_binaries_are_part_of_provenance() {
        let fixture = Fixture::new();
        for name in ["nvinfer_plugin_11.dll", "nvonnxparser_11.dll", "l-mpv_convert_fp16.exe"] {
            record_runtime(&fixture.0, "TensorRT").unwrap();
            assert!(runtime_current(&fixture.0, "TensorRT"));
            let path = fixture.0.join("inference").join(name);
            fs::write(&path, b"corrupted nonempty component").unwrap();
            assert!(!runtime_current(&fixture.0, "TensorRT"), "{name} must not be reused");
            fs::write(path, name.as_bytes()).unwrap();
        }
    }
    #[test]
    fn backend_records_are_independent_and_partial_installs_never_become_ready() {
        let f = Fixture::new();
        record_runtime(&f.0, "DirectML").unwrap();
        record_runtime(&f.0, "TensorRT").unwrap();
        invalidate_runtime(&f.0, "TensorRT").unwrap();
        assert!(!runtime_current(&f.0, "TensorRT"));
        assert!(runtime_current(&f.0, "DirectML"));
        fs::write(f.0.join("inference/aji.dll"), b"new bridge").unwrap();
        assert!(!runtime_current(&f.0, "DirectML"));
        fs::remove_file(f.0.join("inference/aji_dml.dll")).unwrap();
        assert!(record_runtime(&f.0, "DirectML").is_err());
        assert!(!runtime_current(&f.0, "DirectML"));
    }
    #[test]
    fn model_context_requires_matching_runtime_model_and_gpu() {
        let f = Fixture::new();
        let model = f.0.join("models/a.onnx");
        fs::write(&model, b"onnx").unwrap();
        record_runtime(&f.0, "TensorRT").unwrap();
        assert!(!model_current(&f.0, &model, "gpu1"));
        record_model(&f.0, &model, "gpu1").unwrap();
        assert!(model_current(&f.0, &model, "gpu1"));
        assert!(!model_current(&f.0, &model, "gpu2"));
        fs::write(&model, b"changed onnx").unwrap();
        assert!(!model_current(&f.0, &model, "gpu1"));
        record_model(&f.0, &model, "gpu1").unwrap();
        fs::write(f.0.join("inference/nvinfer_11.dll"), b"different runtime").unwrap();
        assert!(!model_current(&f.0, &model, "gpu1"));
    }
    #[test]
    fn rebuild_archives_only_selected_model_cache_and_preserves_onnx() {
        let f = Fixture::new();
        let model = f.0.join("models/a.onnx");
        fs::write(&model, b"onnx").unwrap();
        let engine = model.parent().unwrap().join(format!(
            "aji-{:08x}.old.engine",
            super::super::config::crc32_ieee(b"a")
        ));
        fs::write(&engine, b"old compiled engine").unwrap();
        fs::write(model.with_file_name("a.timing.cache"), b"old timings").unwrap();
        fs::write(model.with_file_name("unrelated.engine"), b"another model").unwrap();
        archive_model_cache(&model).unwrap();
        assert!(model.is_file());
        assert!(!engine.exists());
        assert!(model.with_file_name("unrelated.engine").is_file());
        let archived = fs::read_dir(model.parent().unwrap().join("_stale"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert!(archived.join(engine.file_name().unwrap()).is_file());
    }
    #[test]
    fn rejects_downloads_for_another_dependency_contract() {
        let pins: serde_json::Value = serde_json::from_str(include_str!(
            "../../../scripts/animejanai-dependencies.json"
        ))
        .unwrap();
        let mut remote = serde_json::json!({"animejanai":pins["animejanai"],"aji":pins["aji"],"tensorrt":pins["tensorrt"],"libmpv":format!("https://github.com/the-database/mpv-winbuild/releases/download/{}/{}",pins["mpv_release"].as_str().unwrap(),pins["mpv_asset"].as_str().unwrap())});
        remote["archives"] = serde_json::json!({"aji-windows-x64.zip":{"sha256":"0".repeat(64)}});
        assert!(verify_download_contract(&remote).is_ok());
        remote["aji"] = "old bridge".into();
        assert!(verify_download_contract(&remote).is_err());
        assert!(verify_download_contract(&serde_json::json!({})).is_err());
    }

    #[test]
    fn preserving_bytes_with_changed_mtime_keeps_runtime_and_model_valid() {
        let f = Fixture::new();
        let model = f.0.join("models/a.onnx");
        fs::write(&model, b"onnx-binary-payload").unwrap();
        record_runtime(&f.0, "DirectML").unwrap();
        record_runtime(&f.0, "TensorRT").unwrap();
        record_model(&f.0, &model, "gpu1").unwrap();

        // Wait for system clock tick and overwrite the same bytes, changing mtime
        std::thread::sleep(std::time::Duration::from_millis(20));
        let ort = f.0.join("inference/onnxruntime.dll");
        let nvinfer = f.0.join("inference/nvinfer_11.dll");
        fs::write(&ort, b"onnxruntime.dll").unwrap();
        fs::write(&nvinfer, b"nvinfer_11.dll").unwrap();
        fs::write(&model, b"onnx-binary-payload").unwrap();

        assert!(runtime_current(&f.0, "DirectML"));
        assert!(runtime_current(&f.0, "TensorRT"));
        assert!(model_current(&f.0, &model, "gpu1"));
    }

    #[test]
    fn tensorrt_runtime_detects_missing_builder_for_new_gpu_sm() {
        let f = Fixture::new();
        // Only nvinfer_builder_resource_sm120.dll is installed in the fixture
        assert!(runtime_supports_gpu_sm(&f.0, "sm120"));
        assert!(!runtime_supports_gpu_sm(&f.0, "sm89"));

        // Verify filename format with version suffix (TensorRT 11: sm89_11)
        fs::write(
            f.0.join("inference/nvinfer_builder_resource_sm89_11.dll"),
            b"sm89-11-builder",
        )
        .unwrap();
        assert!(runtime_supports_gpu_sm(&f.0, "sm89"));

        fs::write(
            f.0.join("inference/nvinfer_builder_resource_ptx.dll"),
            b"ptx-builder",
        )
        .unwrap();
        assert!(runtime_supports_gpu_sm(&f.0, "sm90"));
    }

    #[test]
    fn prune_stale_archives_enforces_generation_and_byte_limits() {
        let f = Fixture::new();
        let stale = f.0.join("models/_stale");
        for idx in 1..=4 {
            let snap = stale.join(format!("100{idx}"));
            fs::create_dir_all(&snap).unwrap();
            fs::write(snap.join("item.bin"), vec![b'x'; 200]).unwrap();
        }
        prune_stale_archives(&stale, 2, 10_000);
        let remaining: Vec<String> = fs::read_dir(&stale)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(remaining.len(), 2);
        assert!(remaining.contains(&"1004".to_string()));
        assert!(remaining.contains(&"1003".to_string()));

        // With a 250-byte limit, only 1 snapshot of 200 bytes remains
        prune_stale_archives(&stale, 2, 250);
        let remaining_after_byte_cap: Vec<String> = fs::read_dir(&stale)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(remaining_after_byte_cap, vec!["1004".to_string()]);
    }

    #[test]
    fn verify_downloaded_archive_checks_sha256_and_rejects_tampered_files() {
        let f = Fixture::new();
        let archive = f.0.join("aji-windows-x64.zip");
        let payload = b"test-archive-content-for-sha256";
        fs::write(&archive, payload).unwrap();
        let hash = sha256_bytes(payload);

        let contract = serde_json::json!({
            "archives": {
                "aji-windows-x64.zip": {
                    "sha256": hash,
                    "size": payload.len()
                }
            }
        });

        assert!(verify_downloaded_archive(&contract, "aji-windows-x64.zip", &archive).is_ok());
        assert!(verify_downloaded_archive(&contract, "missing.zip", &archive).is_err());

        fs::write(&archive, b"tampered-archive-content-for-sha").unwrap();
        assert!(verify_downloaded_archive(&contract, "aji-windows-x64.zip", &archive).is_err());

        // Old contracts without archive digests cannot verify downloads.
        let legacy_contract = serde_json::json!({
            "animejanai": "3.9.0",
            "aji": "v0.17.1",
            "tensorrt": "11.4.0.106"
        });
        assert!(verify_downloaded_archive(&legacy_contract, "aji-windows-x64.zip", &archive).is_err());
    }

    #[test]
    fn archive_must_match_every_declared_hash() {
        let fixture = Fixture::new();
        let archive = fixture.0.join("dual-hash.zip");
        let bytes = b"archive with two independent integrity digests";
        fs::write(&archive, bytes).unwrap();
        let mut contract = serde_json::json!({"archives": {"dual-hash.zip": {
            "sha256": sha256_bytes(bytes),
            "blake3": blake3::hash(bytes).to_hex().to_string(),
            "size": bytes.len()
        }}});
        assert!(verify_downloaded_archive(&contract, "dual-hash.zip", &archive).is_ok());
        contract["archives"]["dual-hash.zip"]["blake3"] = "0".repeat(64).into();
        assert!(verify_downloaded_archive(&contract, "dual-hash.zip", &archive).is_err());
        contract["archives"]["dual-hash.zip"]["blake3"] = blake3::hash(bytes).to_hex().to_string().into();
        contract["archives"]["dual-hash.zip"]["sha256"] = "0".repeat(64).into();
        assert!(verify_downloaded_archive(&contract, "dual-hash.zip", &archive).is_err());
    }

    #[test]
    fn changed_trt_plugin_invalidates_existing_model_engine() {
        let fixture = Fixture::new();
        let model = fixture.0.join("models/plugin-model.onnx");
        fs::write(&model, b"unchanged ONNX").unwrap();
        record_runtime(&fixture.0, "TensorRT").unwrap();
        record_model(&fixture.0, &model, "same-gpu").unwrap();
        assert!(model_current(&fixture.0, &model, "same-gpu"));
        fs::write(fixture.0.join("inference/nvinfer_plugin_11.dll"), b"new plugin implementation").unwrap();
        record_runtime(&fixture.0, "TensorRT").unwrap();
        assert!(!model_current(&fixture.0, &model, "same-gpu"));
    }

    #[test]
    fn archives_without_integrity_records_are_not_verified() {
        let fixture = Fixture::new();
        let archive = fixture.0.join("unknown.zip");
        fs::write(&archive, b"unverified bytes").unwrap();
        assert!(verify_downloaded_archive(&serde_json::json!({}), "unknown.zip", &archive).is_err());
        assert!(validate_contract_archives(&serde_json::json!({})).is_err());
        let invalid = serde_json::json!({"archives":{"unknown.zip":{
            "sha256":"broken", "blake3":"0".repeat(64)
        }}});
        assert!(validate_contract_archives(&invalid).is_err());
    }

    #[test]
    fn model_cache_survives_aji_bridge_and_libmpv_update_when_trt_core_is_unchanged() {
        let f = Fixture::new();
        let model = f.0.join("models/a.onnx");
        fs::write(&model, b"onnx-v1").unwrap();
        record_runtime(&f.0, "TensorRT").unwrap();
        record_model(&f.0, &model, "gpu1").unwrap();
        assert!(model_current(&f.0, &model, "gpu1"));

        // Update libmpv-2.dll and the aji.dll + aji_trt.dll bridge (do NOT touch nvinfer_11.dll/trtexec.exe)
        fs::write(f.0.join("libmpv-2.dll"), b"mpv-updated-v042").unwrap();
        fs::write(f.0.join("inference/aji.dll"), b"aji-v025").unwrap();
        fs::write(f.0.join("inference/aji_trt.dll"), b"aji-trt-v025").unwrap();
        record_runtime(&f.0, "TensorRT").unwrap();

        // The .engine cache remains valid and automatically updates its stamp
        assert!(model_current(&f.0, &model, "gpu1"));

        // However, if the TensorRT compiler/runtime itself updated (nvinfer_11.dll), the cache becomes stale
        fs::write(f.0.join("inference/nvinfer_11.dll"), b"nvinfer-12-new").unwrap();
        record_runtime(&f.0, "TensorRT").unwrap();
        assert!(!model_current(&f.0, &model, "gpu1"));
    }
}
