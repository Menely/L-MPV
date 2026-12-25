//! Player-owned screenshots manifest engine.
//!
//! Tracks only folders and files created by L-MPV inside `data/screenshots_manifest.json`
//! with an O(1) normalized in-memory index, lock-free-I/O BFS bootstrap for legacy
//! shots, folder-mtime-aware snapshot revalidation, and serialized non-blocking
//! atomic disk persistence.

use super::naming::{
    is_supported_image, looks_like_player_screenshot, normalize_rel_path, rel_lookup_key,
    to_slash_string,
};
use super::shell::{is_default_screenshots_root, is_hidden_or_link, modified_ms, normalize_root_key};
use super::types::{ResolvedScreenshotTarget, ScreenshotFileItem, ScreenshotFolderNode};
use crate::commands::types::{get_data_dir, write_atomic};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock, RwLock};
use std::thread;
use std::time::{Duration, Instant};

pub(crate) const MAX_SCAN_DEPTH: usize = 8;
pub(crate) const MAX_SCAN_FOLDERS: usize = 500;
pub(crate) const MAX_RECURSIVE_FILES: usize = 2000;

const MANIFEST_FILE_NAME: &str = "screenshots_manifest.json";
const MANIFEST_VERSION: u32 = 1;
const RECENT_CAPTURE_GRACE: Duration = Duration::from_secs(10);
const STATS_FULL_REVALIDATE_TTL: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct DiskRootEntry {
    #[serde(default)]
    bootstrapped: bool,
    #[serde(default)]
    folders: BTreeSet<String>,
    #[serde(default)]
    files: BTreeSet<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct DiskManifest {
    version: u32,
    #[serde(default)]
    roots: HashMap<String, DiskRootEntry>,
}

#[derive(Debug, Clone)]
struct TrackedFileRecord {
    rel_path: String,
    size_bytes: u64,
    modified_ms: u64,
    ext: String,
    stats_valid: bool,
}

#[derive(Debug, Clone, Default)]
struct RootIndex {
    bootstrapped: bool,
    /// Map `rel_lookup_key` -> display folder rel path.
    folders: HashMap<String, String>,
    /// Map `rel_lookup_key` -> tracked file record.
    files: HashMap<String, TrackedFileRecord>,
    /// Cached directory `modified_ms` keyed by folder `rel_lookup_key` (`""` for root).
    dir_mtimes: HashMap<String, u64>,
    last_full_verify: Option<Instant>,
}

#[derive(Default)]
struct ManifestState {
    loaded: bool,
    roots: HashMap<String, RootIndex>,
}

#[derive(Default)]
struct PersistCoordinator {
    pending_gen: u64,
    flushed_gen: u64,
}

static MANIFEST_STATE: OnceLock<RwLock<ManifestState>> = OnceLock::new();
static MANIFEST_LOAD_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static RECENT_CAPTURES: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
static PERSIST_SIGNAL: OnceLock<(Mutex<PersistCoordinator>, Condvar)> = OnceLock::new();
static PERSIST_WORKER_STARTED: OnceLock<()> = OnceLock::new();

fn manifest_state() -> &'static RwLock<ManifestState> {
    MANIFEST_STATE.get_or_init(|| RwLock::new(ManifestState::default()))
}

fn manifest_file_path() -> Result<PathBuf, String> {
    Ok(get_data_dir()?.join(MANIFEST_FILE_NAME))
}

fn persist_signal() -> &'static (Mutex<PersistCoordinator>, Condvar) {
    PERSIST_SIGNAL.get_or_init(|| (Mutex::new(PersistCoordinator::default()), Condvar::new()))
}

fn ensure_persist_worker_started() {
    PERSIST_WORKER_STARTED.get_or_init(|| {
        let builder = thread::Builder::new().name("lmpv-manifest-io".into());
        if let Err(err) = builder.spawn(persist_worker_loop) {
            crate::logging::log_warn(
                "screenshots-manifest",
                &format!("Failed to spawn manifest persistence worker: {err}"),
            );
        }
    });
}

/// Flushes any pending asynchronous manifest changes to disk synchronously.
/// Called during application shutdown so recent captures/deletions are never lost.
pub fn flush_screenshots_manifest() {
    let target_gen = {
        let (lock, _) = persist_signal();
        let Ok(guard) = lock.lock() else {
            return;
        };
        if guard.flushed_gen >= guard.pending_gen {
            return;
        }
        guard.pending_gen
    };

    if let Ok(path) = manifest_file_path() {
        if let Some(snapshot) = snapshot_disk_manifest() {
            persist_disk_manifest_sync(&path, &snapshot);
            let (lock, _) = persist_signal();
            if let Ok(mut guard) = lock.lock() {
                guard.flushed_gen = guard.flushed_gen.max(target_gen);
            }
        }
    }
}

fn persist_worker_loop() {
    let (lock, cvar) = persist_signal();
    loop {
        let target_gen = {
            let Ok(mut guard) = lock.lock() else {
                return;
            };
            while guard.flushed_gen >= guard.pending_gen {
                guard = match cvar.wait(guard) {
                    Ok(g) => g,
                    Err(_) => return,
                };
            }
            guard.pending_gen
        };

        if let Ok(path) = manifest_file_path() {
            if let Some(snapshot) = snapshot_disk_manifest() {
                persist_disk_manifest_sync(&path, &snapshot);
            }
        }

        if let Ok(mut guard) = lock.lock() {
            guard.flushed_gen = guard.flushed_gen.max(target_gen);
        }
    }
}

fn schedule_persist() {
    ensure_persist_worker_started();
    let (lock, cvar) = persist_signal();
    if let Ok(mut guard) = lock.lock() {
        guard.pending_gen = guard.pending_gen.saturating_add(1);
        cvar.notify_one();
    }
}

fn snapshot_disk_manifest() -> Option<DiskManifest> {
    let guard = manifest_state().read().ok()?;
    let mut roots = HashMap::with_capacity(guard.roots.len());
    for (root_key, idx) in &guard.roots {
        roots.insert(
            root_key.clone(),
            DiskRootEntry {
                bootstrapped: idx.bootstrapped,
                folders: idx.folders.values().cloned().collect(),
                files: idx.files.values().map(|f| f.rel_path.clone()).collect(),
            },
        );
    }
    Some(DiskManifest {
        version: MANIFEST_VERSION,
        roots,
    })
}

fn persist_disk_manifest_sync(manifest_path: &Path, manifest: &DiskManifest) {
    match serde_json::to_string_pretty(manifest) {
        Ok(json) => {
            if let Err(err) = write_atomic(manifest_path, json.as_bytes(), false) {
                crate::logging::log_warn(
                    "screenshots-manifest",
                    &format!("Failed to persist screenshots manifest: {err}"),
                );
            }
        }
        Err(err) => {
            crate::logging::log_warn(
                "screenshots-manifest",
                &format!("Failed to serialize screenshots manifest: {err}"),
            );
        }
    }
}

fn sanitize_manifest_rel(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.starts_with('/') || trimmed.starts_with('\\') {
        return None;
    }
    let path = normalize_rel_path(trimmed).ok()?;
    let slash = to_slash_string(&path);
    if slash.is_empty() {
        None
    } else {
        Some(slash)
    }
}

fn insert_folder_with_ancestors(folders: &mut HashMap<String, String>, folder_rel: &str) -> bool {
    let mut changed = false;
    let mut acc = String::new();
    for part in folder_rel.split('/').filter(|p| !p.is_empty()) {
        if !acc.is_empty() {
            acc.push('/');
        }
        acc.push_str(part);
        let key = rel_lookup_key(&acc);
        if let std::collections::hash_map::Entry::Vacant(slot) = folders.entry(key) {
            slot.insert(acc.clone());
            changed = true;
        }
    }
    changed
}

fn insert_file_record(
    files: &mut HashMap<String, TrackedFileRecord>,
    rel_path: String,
    size_bytes: u64,
    modified_ms: u64,
    stats_valid: bool,
) -> bool {
    let trimmed = rel_path.trim_matches('/').to_string();
    if trimmed.is_empty() {
        return false;
    }
    let key = rel_lookup_key(&trimmed);
    let ext = Path::new(&trimmed)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    if let Some(existing) = files.get_mut(&key) {
        if stats_valid
            && (!existing.stats_valid
                || existing.size_bytes != size_bytes
                || existing.modified_ms != modified_ms)
        {
            existing.size_bytes = size_bytes;
            existing.modified_ms = modified_ms;
            existing.stats_valid = true;
        }
        return false;
    }

    files.insert(
        key,
        TrackedFileRecord {
            rel_path: trimmed,
            size_bytes,
            modified_ms,
            ext,
            stats_valid,
        },
    );
    true
}

fn ensure_manifest_loaded() -> Result<(), String> {
    if let Ok(read) = manifest_state().read() {
        if read.loaded {
            return Ok(());
        }
    }

    let load_guard = MANIFEST_LOAD_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .map_err(|_| "Manifest load lock error".to_string())?;

    if let Ok(read) = manifest_state().read() {
        if read.loaded {
            drop(load_guard);
            return Ok(());
        }
    }

    let manifest_path = manifest_file_path()?;
    let disk = fs::read_to_string(&manifest_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<DiskManifest>(&raw).ok())
        .filter(|m| m.version == MANIFEST_VERSION)
        .unwrap_or_default();

    let mut invalid_entries = 0usize;
    let mut parsed_roots: HashMap<String, RootIndex> = HashMap::with_capacity(disk.roots.len());

    for (root_key, entry) in disk.roots {
        let mut idx = RootIndex {
            bootstrapped: entry.bootstrapped,
            ..Default::default()
        };
        for raw_folder in entry.folders {
            if let Some(clean) = sanitize_manifest_rel(&raw_folder) {
                insert_folder_with_ancestors(&mut idx.folders, &clean);
            } else {
                invalid_entries += 1;
            }
        }
        for raw_file in entry.files {
            if let Some(clean) = sanitize_manifest_rel(&raw_file) {
                if let Some((parent, _)) = clean.rsplit_once('/') {
                    insert_folder_with_ancestors(&mut idx.folders, parent);
                }
                insert_file_record(&mut idx.files, clean, 0, 0, false);
            } else {
                invalid_entries += 1;
            }
        }
        parsed_roots.insert(root_key, idx);
    }

    if invalid_entries > 0 {
        crate::logging::log_warn(
            "screenshots-manifest",
            &format!("Ignored {invalid_entries} invalid path entries in manifest"),
        );
    }

    let mut write = manifest_state()
        .write()
        .map_err(|_| "Manifest state write lock error".to_string())?;
    if !write.loaded {
        for (root_key, disk_idx) in parsed_roots {
            let target = write.roots.entry(root_key).or_default();
            target.bootstrapped |= disk_idx.bootstrapped;
            for (_, folder_rel) in disk_idx.folders {
                insert_folder_with_ancestors(&mut target.folders, &folder_rel);
            }
            for (_, file_rec) in disk_idx.files {
                insert_file_record(
                    &mut target.files,
                    file_rec.rel_path,
                    file_rec.size_bytes,
                    file_rec.modified_ms,
                    file_rec.stats_valid,
                );
            }
        }
        write.loaded = true;
    }

    drop(write);
    drop(load_guard);
    Ok(())
}

fn recent_capture_key(root_key: &str, rel_path: &str) -> String {
    format!("{root_key}\0{}", rel_lookup_key(rel_path))
}

fn mark_recent_capture(root_key: &str, rel_path: &str) {
    let map = RECENT_CAPTURES.get_or_init(|| Mutex::new(HashMap::new()));
    let Ok(mut guard) = map.lock() else {
        return;
    };
    let now = Instant::now();
    guard.retain(|_, ts| now.duration_since(*ts) <= RECENT_CAPTURE_GRACE);
    guard.insert(recent_capture_key(root_key, rel_path), now);
}

fn snapshot_recent_captures(root_key: &str) -> HashSet<String> {
    let Some(map) = RECENT_CAPTURES.get() else {
        return HashSet::new();
    };
    let Ok(guard) = map.lock() else {
        return HashSet::new();
    };
    let prefix = format!("{root_key}\0");
    let mut keys = HashSet::new();
    for (k, ts) in guard.iter() {
        if ts.elapsed() <= RECENT_CAPTURE_GRACE {
            if let Some(rel_key) = k.strip_prefix(&prefix) {
                keys.insert(rel_key.to_string());
            }
        }
    }
    keys
}

/// Records a screenshot created by L-MPV into memory immediately and queues
/// crash-safe atomic persistence on the background worker.
pub fn register_player_screenshot(target: &ResolvedScreenshotTarget) {
    let root_key = normalize_root_key(&target.root);
    mark_recent_capture(&root_key, &target.file_rel_path);

    if let Err(err) = ensure_manifest_loaded() {
        crate::logging::log_warn(
            "screenshots-manifest",
            &format!("Failed to load manifest while registering capture: {err}"),
        );
    }

    if let Ok(mut write) = manifest_state().write() {
        let entry = write.roots.entry(root_key).or_default();
        if !target.folder_rel_path.is_empty() {
            insert_folder_with_ancestors(&mut entry.folders, &target.folder_rel_path);
        }
        let parent_key = rel_lookup_key(&target.folder_rel_path);
        entry.dir_mtimes.remove(&parent_key);
        insert_file_record(
            &mut entry.files,
            target.file_rel_path.clone(),
            0,
            0,
            false,
        );
    }

    schedule_persist();
}

pub(crate) fn is_file_tracked_for_root(root: &Path, rel_path: &str) -> Result<bool, String> {
    ensure_manifest_loaded()?;
    let root_key = normalize_root_key(root);
    let key = rel_lookup_key(rel_path);
    let read = manifest_state()
        .read()
        .map_err(|_| "Manifest lock error".to_string())?;
    Ok(read
        .roots
        .get(&root_key)
        .is_some_and(|entry| entry.files.contains_key(&key)))
}

pub(crate) fn is_folder_tracked_for_root(root: &Path, rel_path: &str) -> Result<bool, String> {
    ensure_manifest_loaded()?;
    let root_key = normalize_root_key(root);
    let key = rel_lookup_key(rel_path);
    let read = manifest_state()
        .read()
        .map_err(|_| "Manifest lock error".to_string())?;
    Ok(read
        .roots
        .get(&root_key)
        .is_some_and(|entry| entry.folders.contains_key(&key)))
}

pub(crate) fn remove_deleted_from_manifest(root: &Path, deleted_rels: &[String]) {
    if deleted_rels.is_empty() {
        return;
    }
    let root_key = normalize_root_key(root);
    let Ok(mut write) = manifest_state().write() else {
        return;
    };
    let Some(entry) = write.roots.get_mut(&root_key) else {
        return;
    };
    let mut dirty = false;
    for rel in deleted_rels {
        let key = rel_lookup_key(rel);
        if entry.files.remove(&key).is_some() {
            if let Some((parent, _)) = key.rsplit_once('/') {
                entry.dir_mtimes.remove(parent);
            } else {
                entry.dir_mtimes.remove("");
            }
            dirty = true;
        }
    }
    drop(write);
    if dirty {
        schedule_persist();
    }
}

struct BootstrapScanResult {
    folders: Vec<String>,
    files: Vec<(String, u64, u64)>,
    dir_mtimes: HashMap<String, u64>,
    truncated: bool,
}

/// Runs a lock-free one-time bounded breadth-first scan of `root` using
/// `DirEntry::file_type()` + player filename heuristics before touching metadata.
fn bootstrap_root_manifest_disk(root: &Path, in_default_root: bool) -> BootstrapScanResult {
    let max_depth = if in_default_root { MAX_SCAN_DEPTH } else { 1 };
    let mut queue: VecDeque<(PathBuf, PathBuf, usize)> = VecDeque::new();
    queue.push_back((root.to_path_buf(), PathBuf::new(), 0));

    let mut result = BootstrapScanResult {
        folders: Vec::new(),
        files: Vec::new(),
        dir_mtimes: HashMap::new(),
        truncated: false,
    };
    let mut scanned_folders: usize = 0;

    while let Some((abs_dir, rel_dir, depth)) = queue.pop_front() {
        let Ok(entries) = fs::read_dir(&abs_dir) else {
            continue;
        };
        if let Ok(dir_meta) = fs::symlink_metadata(&abs_dir) {
            result
                .dir_mtimes
                .insert(rel_lookup_key(&to_slash_string(&rel_dir)), modified_ms(&dir_meta));
        }

        let folder_rel = to_slash_string(&rel_dir);
        let mut folder_added = folder_rel.is_empty();
        let mut subdirs: Vec<(PathBuf, String)> = Vec::new();

        for dir_entry in entries.flatten() {
            let name = dir_entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            let Ok(ftype) = dir_entry.file_type() else {
                continue;
            };
            if ftype.is_symlink() {
                continue;
            }
            let path = dir_entry.path();

            if ftype.is_file() {
                if !is_supported_image(&path) {
                    continue;
                }
                let file_rel = to_slash_string(&rel_dir.join(&name));
                if !looks_like_player_screenshot(&file_rel, in_default_root) {
                    continue;
                }
                let Ok(meta) = dir_entry.metadata() else {
                    continue;
                };
                if is_hidden_or_link(&meta, &name) {
                    continue;
                }
                result
                    .files
                    .push((file_rel, meta.len(), modified_ms(&meta)));
                if !folder_added {
                    result.folders.push(folder_rel.clone());
                    folder_added = true;
                }
            } else if ftype.is_dir() && depth < max_depth {
                let Ok(meta) = dir_entry.metadata() else {
                    continue;
                };
                if !is_hidden_or_link(&meta, &name) {
                    subdirs.push((path, name));
                }
            }
        }

        subdirs.sort_by_key(|a| a.1.to_lowercase());
        for (sub_abs, sub_name) in subdirs {
            if scanned_folders >= MAX_SCAN_FOLDERS {
                result.truncated = true;
                break;
            }
            scanned_folders += 1;
            queue.push_back((sub_abs, rel_dir.join(sub_name), depth + 1));
        }

        if result.truncated {
            break;
        }
    }

    result
}

fn rollup_folder_metrics(folders: &mut [ScreenshotFolderNode]) {
    let mut index_by_path: HashMap<String, usize> = HashMap::with_capacity(folders.len());
    for (idx, folder) in folders.iter().enumerate() {
        index_by_path.insert(folder.rel_path.clone(), idx);
    }

    let mut order: Vec<usize> = (0..folders.len()).collect();
    order.sort_by_key(|&i| std::cmp::Reverse(folders[i].rel_path.matches('/').count()));

    for idx in order {
        let Some(parent_key) = folders[idx].parent_rel_path.clone() else {
            continue;
        };
        let child_total = folders[idx].total_file_count;
        let child_latest = folders[idx].latest_modified_ms;
        if let Some(&parent_idx) = index_by_path.get(&parent_key) {
            folders[parent_idx].total_file_count =
                folders[parent_idx].total_file_count.saturating_add(child_total);
            if child_latest > folders[parent_idx].latest_modified_ms {
                folders[parent_idx].latest_modified_ms = child_latest;
            }
        }
    }
}

enum StatOutcome {
    Present { size_bytes: u64, modified_ms: u64 },
    Missing,
}

fn verify_file_on_disk(root: &Path, rel_path: &str) -> StatOutcome {
    let mut abs_file = root.to_path_buf();
    for part in rel_path.split('/').filter(|p| !p.is_empty()) {
        abs_file.push(part);
    }
    let name = abs_file
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");
    match fs::symlink_metadata(&abs_file) {
        Ok(meta) if meta.is_file() && meta.len() > 0 && !is_hidden_or_link(&meta, name) => {
            StatOutcome::Present {
                size_bytes: meta.len(),
                modified_ms: modified_ms(&meta),
            }
        }
        _ => StatOutcome::Missing,
    }
}

struct VerifyBatch {
    files_to_stat: Vec<(String, String)>,
    new_dir_mtimes: HashMap<String, u64>,
    did_full_verify: bool,
}

fn collect_verify_batch(
    root: &Path,
    entry: &RootIndex,
    requested_rel_key: &str,
    is_recursive: bool,
    force_refresh: bool,
) -> VerifyBatch {
    let need_full = force_refresh
        || entry
            .last_full_verify
            .is_none_or(|ts| ts.elapsed() >= STATS_FULL_REVALIDATE_TTL);

    let mut new_dir_mtimes = HashMap::with_capacity(entry.folders.len() + 1);
    let mut dirty_dirs: HashSet<String> = HashSet::new();

    // Always capture current folder mtimes (fast single stat per folder) so
    // subsequent folder navigation skips untouched subdirectories even right after a full refresh.
    let mut dirs_to_check: Vec<(&str, &str)> = vec![("", "")];
    for (k, rel) in &entry.folders {
        dirs_to_check.push((k.as_str(), rel.as_str()));
    }
    for (dir_key, dir_rel) in dirs_to_check {
        let mut abs_dir = root.to_path_buf();
        for part in dir_rel.split('/').filter(|p| !p.is_empty()) {
            abs_dir.push(part);
        }
        if let Ok(meta) = fs::symlink_metadata(&abs_dir) {
            if meta.is_dir() {
                let mtime = modified_ms(&meta);
                new_dir_mtimes.insert(dir_key.to_string(), mtime);
                if !need_full && entry.dir_mtimes.get(dir_key).copied() != Some(mtime) {
                    dirty_dirs.insert(dir_key.to_string());
                }
                continue;
            }
        }
        if !need_full {
            dirty_dirs.insert(dir_key.to_string());
        }
    }

    let mut files_to_stat = Vec::new();
    for (file_key, rec) in &entry.files {
        let parent_key = file_key
            .rsplit_once('/')
            .map(|(p, _)| p)
            .unwrap_or("");
        let should_stat = need_full
            || !rec.stats_valid
            || is_recursive
            || parent_key == requested_rel_key
            || dirty_dirs.contains(parent_key);
        if should_stat {
            files_to_stat.push((file_key.clone(), rec.rel_path.clone()));
        }
    }

    VerifyBatch {
        files_to_stat,
        new_dir_mtimes,
        did_full_verify: need_full,
    }
}

fn select_snapshot_files(
    mut verified_files: Vec<ScreenshotFileItem>,
    active_rel: &str,
    is_recursive: bool,
    recursive_limit: usize,
) -> Vec<ScreenshotFileItem> {
    if is_recursive {
        verified_files.sort_by(|a, b| {
            b.modified_ms
                .cmp(&a.modified_ms)
                .then_with(|| a.name.cmp(&b.name))
        });
        verified_files.truncate(recursive_limit);
        return verified_files;
    }

    let active_key = rel_lookup_key(active_rel);
    let mut files: Vec<ScreenshotFileItem> = verified_files
        .into_iter()
        .filter(|f| {
            let parent = f.rel_path.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
            rel_lookup_key(parent) == active_key
        })
        .collect();

    files.sort_by(|a, b| {
        b.modified_ms
            .cmp(&a.modified_ms)
            .then_with(|| a.name.cmp(&b.name))
    });
    files
}

fn build_snapshot_view(
    entry: &mut RootIndex,
    root_key: &str,
    requested_rel: &str,
    is_recursive: bool,
    stat_results: Vec<(String, StatOutcome)>,
    new_dir_mtimes: HashMap<String, u64>,
    did_full_verify: bool,
) -> (
    String,
    Vec<ScreenshotFolderNode>,
    Vec<ScreenshotFileItem>,
    bool,
    bool,
) {
    let recent_keys = snapshot_recent_captures(root_key);
    let mut dirty = false;

    for (file_key, outcome) in stat_results {
        match outcome {
            StatOutcome::Present {
                size_bytes,
                modified_ms,
            } => {
                if let Some(rec) = entry.files.get_mut(&file_key) {
                    rec.size_bytes = size_bytes;
                    rec.modified_ms = modified_ms;
                    rec.stats_valid = true;
                }
            }
            StatOutcome::Missing => {
                if !recent_keys.contains(&file_key) && entry.files.remove(&file_key).is_some() {
                    dirty = true;
                }
            }
        }
    }

    if did_full_verify {
        entry.last_full_verify = Some(Instant::now());
    }
    if !new_dir_mtimes.is_empty() {
        entry.dir_mtimes = new_dir_mtimes;
    }

    struct FolderAgg {
        direct_count: u32,
        latest_ms: u64,
    }
    let mut active_dirs: HashMap<String, FolderAgg> = HashMap::new();
    let mut verified_files: Vec<ScreenshotFileItem> = Vec::with_capacity(entry.files.len());

    for rec in entry.files.values() {
        if !rec.stats_valid {
            continue;
        }
        verified_files.push(ScreenshotFileItem {
            rel_path: rec.rel_path.clone(),
            name: rec
                .rel_path
                .rsplit('/')
                .next()
                .unwrap_or(&rec.rel_path)
                .to_string(),
            size_bytes: rec.size_bytes,
            modified_ms: rec.modified_ms,
            ext: rec.ext.clone(),
        });
        if let Some((parent_rel, _)) = rec.rel_path.rsplit_once('/') {
            let agg = active_dirs
                .entry(parent_rel.to_string())
                .or_insert(FolderAgg {
                    direct_count: 0,
                    latest_ms: 0,
                });
            agg.direct_count = agg.direct_count.saturating_add(1);
            agg.latest_ms = agg.latest_ms.max(rec.modified_ms);
        }
    }

    let leaf_paths: Vec<String> = active_dirs.keys().cloned().collect();
    for leaf in leaf_paths {
        let mut acc = String::new();
        for part in leaf.split('/').filter(|p| !p.is_empty()) {
            if !acc.is_empty() {
                acc.push('/');
            }
            acc.push_str(part);
            active_dirs.entry(acc.clone()).or_insert(FolderAgg {
                direct_count: 0,
                latest_ms: 0,
            });
        }
    }

    let active_dir_keys: HashSet<String> =
        active_dirs.keys().map(|k| rel_lookup_key(k)).collect();
    let mut recent_dir_keys: HashSet<String> = HashSet::new();
    for rk in &recent_keys {
        if let Some((parent, _)) = rk.rsplit_once('/') {
            let mut acc = String::new();
            for part in parent.split('/').filter(|p| !p.is_empty()) {
                if !acc.is_empty() {
                    acc.push('/');
                }
                acc.push_str(part);
                recent_dir_keys.insert(acc.clone());
            }
        }
    }
    let prev_folder_len = entry.folders.len();
    entry.folders.retain(|folder_key, _| {
        active_dir_keys.contains(folder_key) || recent_dir_keys.contains(folder_key)
    });
    for f in active_dirs.keys() {
        if insert_folder_with_ancestors(&mut entry.folders, f) {
            dirty = true;
        }
    }
    if entry.folders.len() != prev_folder_len {
        dirty = true;
    }

    let mut sorted_folder_keys: Vec<String> = active_dirs.keys().cloned().collect();
    sorted_folder_keys.sort_by(|a, b| {
        a.matches('/')
            .count()
            .cmp(&b.matches('/').count())
            .then_with(|| a.to_lowercase().cmp(&b.to_lowercase()))
    });

    let truncated = sorted_folder_keys.len() > MAX_SCAN_FOLDERS;
    sorted_folder_keys.truncate(MAX_SCAN_FOLDERS);

    let mut folders: Vec<ScreenshotFolderNode> = sorted_folder_keys
        .into_iter()
        .filter_map(|rel| {
            let agg = active_dirs.get(&rel)?;
            let (parent_rel_path, name) = match rel.rsplit_once('/') {
                Some((parent, leaf)) => (Some(parent.to_string()), leaf.to_string()),
                None => (None, rel.clone()),
            };
            Some(ScreenshotFolderNode {
                rel_path: rel,
                parent_rel_path,
                name,
                direct_file_count: agg.direct_count,
                total_file_count: agg.direct_count,
                latest_modified_ms: agg.latest_ms,
            })
        })
        .collect();

    rollup_folder_metrics(&mut folders);

    let active_rel = if is_recursive {
        String::new()
    } else {
        let trimmed = requested_rel.replace('\\', "/");
        let trimmed = trimmed.trim().trim_matches('/');
        if trimmed.is_empty() {
            String::new()
        } else {
            let req_key = rel_lookup_key(trimmed);
            folders
                .iter()
                .find(|f| rel_lookup_key(&f.rel_path) == req_key)
                .map(|f| f.rel_path.clone())
                .unwrap_or_default()
        }
    };

    let files = select_snapshot_files(verified_files, &active_rel, is_recursive, MAX_RECURSIVE_FILES);

    (active_rel, folders, files, truncated, dirty)
}

/// Computes the snapshot for `root`, running any first-time bootstrap and stat
/// verification outside global state locks so concurrent player actions stay responsive.
pub(crate) fn compute_root_snapshot(
    root: &Path,
    requested_rel: &str,
    is_recursive: bool,
    force_refresh: bool,
) -> Result<(String, Vec<ScreenshotFolderNode>, Vec<ScreenshotFileItem>, bool), String> {
    ensure_manifest_loaded()?;
    let root_key = normalize_root_key(root);

    let is_bootstrapped = {
        let read = manifest_state()
            .read()
            .map_err(|_| "Manifest lock error".to_string())?;
        read.roots
            .get(&root_key)
            .is_some_and(|entry| entry.bootstrapped)
    };

    let mut truncated_bootstrap = false;
    let mut dirty = false;

    if !is_bootstrapped {
        let in_default_root = is_default_screenshots_root(root);
        let bootstrap = bootstrap_root_manifest_disk(root, in_default_root);
        truncated_bootstrap = bootstrap.truncated;

        let mut write = manifest_state()
            .write()
            .map_err(|_| "Manifest write lock error".to_string())?;
        let entry = write.roots.entry(root_key.clone()).or_default();
        if !entry.bootstrapped {
            for folder in bootstrap.folders {
                insert_folder_with_ancestors(&mut entry.folders, &folder);
            }
            for (file_rel, size_bytes, mtime) in bootstrap.files {
                insert_file_record(&mut entry.files, file_rel, size_bytes, mtime, true);
            }
            for (k, mtime) in bootstrap.dir_mtimes {
                entry.dir_mtimes.insert(k, mtime);
            }
            entry.bootstrapped = true;
            entry.last_full_verify = Some(Instant::now());
            dirty = true;
        }
    }

    let requested_key = rel_lookup_key(requested_rel);
    let entry_snapshot = {
        let read = manifest_state()
            .read()
            .map_err(|_| "Manifest lock error".to_string())?;
        read.roots.get(&root_key).cloned().unwrap_or_default()
    };

    // Perform all filesystem metadata calls OUTSIDE locks.
    let batch = collect_verify_batch(
        root,
        &entry_snapshot,
        &requested_key,
        is_recursive,
        force_refresh,
    );
    let stat_results: Vec<(String, StatOutcome)> = batch
        .files_to_stat
        .into_iter()
        .map(|(k, rel)| {
            let outcome = verify_file_on_disk(root, &rel);
            (k, outcome)
        })
        .collect();

    let (active_rel, folders, files, truncated_view, view_dirty) = {
        let mut write = manifest_state()
            .write()
            .map_err(|_| "Manifest write lock error".to_string())?;
        let entry = write.roots.entry(root_key.clone()).or_default();
        build_snapshot_view(
            entry,
            &root_key,
            requested_rel,
            is_recursive,
            stat_results,
            batch.new_dir_mtimes,
            batch.did_full_verify,
        )
    };

    if dirty || view_dirty {
        schedule_persist();
    }

    Ok((
        active_rel,
        folders,
        files,
        truncated_bootstrap || truncated_view,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_manifest_traversal_paths() {
        assert_eq!(sanitize_manifest_rel("Frieren/shot-0001.png").as_deref(), Some("Frieren/shot-0001.png"));
        assert_eq!(sanitize_manifest_rel("Frieren\\shot-0001.png").as_deref(), Some("Frieren/shot-0001.png"));
        assert!(sanitize_manifest_rel("../Windows/System32/evil.png").is_none());
        assert!(sanitize_manifest_rel("/absolute/path.png").is_none());
        assert!(sanitize_manifest_rel("C:/Windows/System32/evil.png").is_none());
        assert!(sanitize_manifest_rel("   ").is_none());
    }

    #[test]
    fn bootstrap_and_snapshot_hide_foreign_folders_and_photos() {
        let root = std::env::temp_dir().join(format!("lmpv-shot-manifest-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);

        // Foreign folders & images (must be excluded)
        fs::create_dir_all(root.join("Games/MyGame/Saves")).unwrap();
        fs::write(root.join("Games/cover.png"), b"foreign").unwrap();
        fs::write(root.join("random-desktop-photo.png"), b"foreign").unwrap();
        fs::write(root.join("l-mpv-wallpaper-5k-violet.png"), b"foreign").unwrap();

        // Player screenshots (must be included)
        fs::create_dir_all(root.join("Frieren")).unwrap();
        fs::write(root.join("Frieren/Frieren - 01-0001.png"), b"shot1").unwrap();
        fs::write(root.join("mpv-shot0002.png"), b"shot2").unwrap();

        let canonical_root = root.canonicalize().unwrap();
        let root_key = normalize_root_key(&canonical_root);
        let bootstrap = bootstrap_root_manifest_disk(&canonical_root, false);

        let mut entry = RootIndex::default();
        for f in bootstrap.folders {
            insert_folder_with_ancestors(&mut entry.folders, &f);
        }
        for (rel, sz, mtime) in bootstrap.files {
            insert_file_record(&mut entry.files, rel, sz, mtime, true);
        }
        entry.dir_mtimes = bootstrap.dir_mtimes;
        entry.bootstrapped = true;

        // Simulate adding a screenshot captured later by L-MPV even if its folder has 1 file.
        fs::create_dir_all(canonical_root.join("CustomTitle")).unwrap();
        fs::write(canonical_root.join("CustomTitle/episode-0001.png"), b"shot3").unwrap();
        insert_folder_with_ancestors(&mut entry.folders, "CustomTitle");
        insert_file_record(
            &mut entry.files,
            "CustomTitle/episode-0001.png".to_string(),
            0,
            0,
            false,
        );

        // Drop a foreign file into folder AFTER bootstrap matching -0001.png; it must still stay hidden.
        fs::write(canonical_root.join("Frieren/manual-drop-0099.png"), b"foreign").unwrap();

        let batch = collect_verify_batch(&canonical_root, &entry, "", true, true);
        let stats: Vec<_> = batch
            .files_to_stat
            .into_iter()
            .map(|(k, rel)| (k, verify_file_on_disk(&canonical_root, &rel)))
            .collect();
        let (_, folders, all_files, _, _) =
            build_snapshot_view(&mut entry, &root_key, "", true, stats, batch.new_dir_mtimes, true);

        let folder_names: Vec<&str> = folders.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(folder_names, vec!["CustomTitle", "Frieren"]);

        let file_paths: Vec<&str> = all_files.iter().map(|f| f.rel_path.as_str()).collect();
        assert!(file_paths.contains(&"CustomTitle/episode-0001.png"));
        assert!(file_paths.contains(&"Frieren/Frieren - 01-0001.png"));
        assert!(file_paths.contains(&"mpv-shot0002.png"));
        assert!(!file_paths.iter().any(|p| p.contains("Games")));
        assert!(!file_paths.iter().any(|p| p.contains("random-desktop-photo")));
        assert!(!file_paths.iter().any(|p| p.contains("l-mpv-wallpaper")));
        assert!(!file_paths.iter().any(|p| p.contains("manual-drop")));

        // Deleting the last screenshot in CustomTitle hides CustomTitle automatically.
        let _ = fs::remove_file(canonical_root.join("CustomTitle/episode-0001.png"));
        let batch_after = collect_verify_batch(&canonical_root, &entry, "", false, true);
        let stats_after: Vec<_> = batch_after
            .files_to_stat
            .into_iter()
            .map(|(k, rel)| (k, verify_file_on_disk(&canonical_root, &rel)))
            .collect();
        let (_, folders_after, _, _, dirty) = build_snapshot_view(
            &mut entry,
            &root_key,
            "",
            false,
            stats_after,
            batch_after.new_dir_mtimes,
            true,
        );
        assert!(dirty);
        assert_eq!(
            folders_after.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(),
            vec!["Frieren"]
        );

        // Incremental navigation while `last_full_verify` is recent skips untouched subfolders
        // when viewing another folder, while always verifying the active folder itself.
        let nav_root = collect_verify_batch(&canonical_root, &entry, "", false, false);
        assert!(
            !nav_root
                .files_to_stat
                .iter()
                .any(|(_, rel)| rel.starts_with("Frieren/")),
            "untouched subfolder should not be re-statted when navigating root"
        );
        let nav_frieren = collect_verify_batch(&canonical_root, &entry, "frieren", false, false);
        assert!(
            nav_frieren
                .files_to_stat
                .iter()
                .any(|(_, rel)| rel == "Frieren/Frieren - 01-0001.png"),
            "active subfolder must always verify its own files"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn recursive_snapshot_keeps_newest_files_when_truncated() {
        let items = vec![
            ScreenshotFileItem {
                rel_path: "a/old.png".into(),
                name: "old.png".into(),
                size_bytes: 10,
                modified_ms: 100,
                ext: "png".into(),
            },
            ScreenshotFileItem {
                rel_path: "a/newest.png".into(),
                name: "newest.png".into(),
                size_bytes: 10,
                modified_ms: 300,
                ext: "png".into(),
            },
            ScreenshotFileItem {
                rel_path: "a/middle.png".into(),
                name: "middle.png".into(),
                size_bytes: 10,
                modified_ms: 200,
                ext: "png".into(),
            },
        ];

        let selected = select_snapshot_files(items, "", true, 2);
        let names: Vec<&str> = selected.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, vec!["newest.png", "middle.png"]);
    }
}
