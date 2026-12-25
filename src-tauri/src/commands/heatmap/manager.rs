//! Lifecycle manager for background Activity Heatmap analysis tasks.
//!
//! Guarantees no hung (zombie) `ffmpeg` / `ffprobe` processes during rapid
//! switching of media files or heatmap modes.
//! On each new analysis start, the previous process is immediately killed (`kill()`)
//! and the generation counter (`generation_id`) is atomically incremented.

use crate::commands::background_io::{self, ReadWindow, CHECK_INTERVAL};
use crate::mpv_manager::MpvManager;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::sync::{Mutex as StdMutex, Weak};
use std::time::Instant;
use tokio::process::Child;
use tokio::sync::Mutex;

/// Global state manager for background heatmap generation processes.
#[derive(Clone)]
pub struct HeatmapTaskManager {
    /// Atomic generation ID of the currently active request.
    generation_id: Arc<AtomicU64>,
    /// Mutex-protected handle to the active FFmpeg child process and its generation.
    active_child: Arc<Mutex<Option<(u64, Child)>>>,
    read_access: Arc<StdMutex<ReadAccess>>,
}

#[derive(Default)]
struct ReadAccess {
    playback: Option<Weak<MpvManager>>,
    window: ReadWindow,
    checked: Option<Instant>,
    allowed: bool,
}

impl Default for HeatmapTaskManager {
    fn default() -> Self {
        Self::new()
    }
}

impl HeatmapTaskManager {
    /// Creates a new heatmap task manager instance.
    pub fn new() -> Self {
        Self {
            generation_id: Arc::new(AtomicU64::new(0)),
            active_child: Arc::new(Mutex::new(None)),
            read_access: Arc::new(StdMutex::new(ReadAccess::default())),
        }
    }

    /// Starts a new analysis request: increments the generation counter and kills the previous process.
    pub async fn start_request(&self) -> u64 {
        let mut guard = self.active_child.lock().await;
        let next_gen = self.generation_id.fetch_add(1, Ordering::SeqCst) + 1;
        if let Some((_, mut prev_child)) = guard.take() {
            let _ = prev_child.kill().await;
            let _ = prev_child.wait().await;
        }
        next_gen
    }

    /// Forcefully cancels the currently active analysis (on file close or disabling the heatmap).
    pub async fn abort_current(&self) {
        let mut guard = self.active_child.lock().await;
        self.generation_id.fetch_add(1, Ordering::SeqCst);
        if let Some((_, mut prev_child)) = guard.take() {
            let _ = prev_child.kill().await;
            let _ = prev_child.wait().await;
        }
    }

    /// Forcefully stops any active FFmpeg process synchronously on shutdown or exit.
    pub fn shutdown(&self) {
        self.generation_id.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut guard) = self.active_child.try_lock() {
            if let Some((_, mut child)) = guard.take() {
                let _ = child.start_kill();
            }
        }
    }

    /// Registers a spawned FFmpeg child process under the given generation.
    /// If the generation is already stale at registration time, the process is killed immediately.
    pub async fn set_active_child(&self, mut child: Child, expected_gen: u64) -> bool {
        let mut guard = self.active_child.lock().await;
        let current = self.generation_id.load(Ordering::SeqCst);
        if current != expected_gen {
            let _ = child.kill().await;
            let _ = child.wait().await;
            return false;
        }
        if let Some((_, mut old_child)) = guard.take() {
            let _ = old_child.kill().await;
            let _ = old_child.wait().await;
        }
        *guard = Some((expected_gen, child));
        true
    }

    /// Checks whether the request generation is still current (not superseded by a newer request).
    pub fn is_generation_current(&self, expected_gen: u64) -> bool {
        self.generation_id.load(Ordering::SeqCst) == expected_gen
    }

    /// Attach without extending the lifetime of the player/native library.
    pub fn set_playback_source(&self, playback: &Arc<MpvManager>) {
        if let Ok(mut access) = self.read_access.lock() {
            *access = ReadAccess {
                playback: Some(Arc::downgrade(playback)),
                ..Default::default()
            };
        }
    }

    fn reading_allowed(&self) -> bool {
        let Ok(mut access) = self.read_access.lock() else {
            return false;
        };
        if background_io::background_reads_blocked() {
            access.window = ReadWindow::default();
            access.checked = None;
            return false;
        }
        let Some(playback) = access.playback.as_ref().and_then(Weak::upgrade) else {
            return true;
        };
        let now = Instant::now();
        if access
            .checked
            .is_none_or(|checked| now.duration_since(checked) >= CHECK_INTERVAL)
        {
            access.allowed = access
                .window
                .update(background_io::playback_allows_read(&playback), now);
            access.checked = Some(now);
        }
        access.allowed
    }

    pub async fn wait_for_read(&self, generation: u64) -> Result<(), String> {
        loop {
            if !self.is_generation_current(generation) {
                self.clear_active_child(generation).await;
                return Err("TaskCancelled".into());
            }
            if self.reading_allowed() {
                return Ok(());
            }
            tokio::time::sleep(CHECK_INTERVAL).await;
        }
    }

    pub fn wait_for_read_blocking(&self, generation: u64) -> Result<(), String> {
        loop {
            if !self.is_generation_current(generation) {
                return Err("TaskCancelled".into());
            }
            if self.reading_allowed() {
                return Ok(());
            }
            std::thread::sleep(CHECK_INTERVAL);
        }
    }

    /// Clears the process handle after exit (only if it belongs to the specified generation).
    pub async fn clear_active_child(&self, expected_gen: u64) {
        let mut guard = self.active_child.lock().await;
        if let Some((active_gen, _)) = guard.as_ref() {
            if *active_gen == expected_gen {
                if let Some((_, mut finished_child)) = guard.take() {
                    // Error cleanup may run before EOF while the stdout pipe is full.
                    let _ = finished_child.start_kill();
                    let _ = finished_child.wait().await;
                }
            }
        }
    }

    /// Waits for the child process of the given generation to finish and checks its exit status.
    /// Returns `Ok(())` if the process exited successfully (`status.success()`),
    /// or an error if the process failed or the generation became stale.
    pub async fn finish_active_child(&self, expected_gen: u64) -> Result<(), String> {
        let child_opt = {
            let mut guard = self.active_child.lock().await;
            if let Some((active_gen, _)) = guard.as_ref() {
                if *active_gen == expected_gen {
                    guard.take().map(|(_, c)| c)
                } else {
                    None
                }
            } else {
                None
            }
        };

        if !self.is_generation_current(expected_gen) {
            if let Some(mut c) = child_opt {
                let _ = c.kill().await;
                let _ = c.wait().await;
            }
            return Err("TaskCancelled".to_string());
        }

        if let Some(mut child) = child_opt {
            let status = child
                .wait()
                .await
                .map_err(|e| format!("Ошибка ожидания завершения FFmpeg: {}", e))?;
            if !self.is_generation_current(expected_gen) {
                return Err("TaskCancelled".to_string());
            }
            if !status.success() {
                return Err(format!(
                    "Процесс FFmpeg завершился с ненулевым кодом: {:?}",
                    status.code()
                ));
            }
            Ok(())
        } else {
            Err("TaskCancelled".to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waiting_analysis_cancels_and_old_open_cannot_release_new_open() {
        tauri::async_runtime::block_on(async {
            let old_open = background_io::OpenWork::begin(900_001, true);
            let new_open = background_io::OpenWork::begin(900_002, true);
            drop(old_open);
            assert!(background_io::open_work_pending());
            assert!(background_io::selecting_startup_audio());
            let manager = HeatmapTaskManager::new();
            let generation = manager.start_request().await;
            let mut waiting = Box::pin(manager.wait_for_read(generation));
            assert!(
                tokio::time::timeout(std::time::Duration::from_millis(20), &mut waiting)
                    .await
                    .is_err()
            );
            manager.abort_current().await;
            assert_eq!(waiting.await, Err("TaskCancelled".into()));
            new_open.audio_selected();
            assert!(!background_io::selecting_startup_audio());
            assert!(background_io::open_work_pending());
            drop(new_open);
            assert!(!background_io::open_work_pending());
            let generation = manager.start_request().await;
            assert!(manager.wait_for_read(generation).await.is_ok());
        });
    }

    #[test]
    fn generation_and_child_removal_are_serialized() {
        tauri::async_runtime::block_on(async {
            let manager = HeatmapTaskManager::new();
            let guard = manager.active_child.lock().await;
            let mut start = Box::pin(manager.start_request());
            assert!(
                tokio::time::timeout(std::time::Duration::from_millis(5), &mut start)
                    .await
                    .is_err()
            );
            assert!(manager.is_generation_current(0));
            drop(guard);
            let generation = start.await;
            let guard = manager.active_child.lock().await;
            let mut abort = Box::pin(manager.abort_current());
            assert!(
                tokio::time::timeout(std::time::Duration::from_millis(5), &mut abort)
                    .await
                    .is_err()
            );
            assert!(manager.is_generation_current(generation));
            drop(guard);
            abort.await;
            assert!(!manager.is_generation_current(generation));
        });
    }

    #[test]
    fn test_generation_increment_and_cancellation() {
        tauri::async_runtime::block_on(async {
            let manager = HeatmapTaskManager::new();
            assert!(manager.is_generation_current(0));

            let gen1 = manager.start_request().await;
            assert_eq!(gen1, 1);
            assert!(manager.is_generation_current(gen1));

            let gen2 = manager.start_request().await;
            assert_eq!(gen2, 2);
            assert!(!manager.is_generation_current(gen1));
            assert!(manager.is_generation_current(gen2));

            manager.abort_current().await;
            assert!(!manager.is_generation_current(gen2));
        });
    }
}
