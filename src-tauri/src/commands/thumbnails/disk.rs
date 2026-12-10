//! One bounded disk writer per service. Native frames are returned before disk I/O.
use super::cache::{prune_disk, touch, FrameCache};
use std::{
    fs,
    path::PathBuf,
    sync::{
        mpsc::{sync_channel, SyncSender},
        Arc,
    },
};

enum Job {
    Write {
        epoch: u64,
        root: PathBuf,
        directory: PathBuf,
        key: String,
        bytes: Arc<[u8]>,
    },
    /// Update mtime of a read frame (LRU) off the request path.
    Touch { epoch: u64, path: PathBuf },
    /// Complete storyboard file (atomic replacement).
    File {
        epoch: u64,
        root: PathBuf,
        path: PathBuf,
        bytes: Arc<[u8]>,
    },
}

pub(super) struct DiskWriter {
    sender: SyncSender<Job>,
}

impl DiskWriter {
    pub fn new() -> Self {
        let (sender, receiver) = sync_channel::<Job>(16);
        std::thread::spawn(move || {
            let mut writer = FrameCache::default();
            let mut writes = 0usize;
            while let Ok(job) = receiver.recv() {
                let Ok(_lock) = crate::app_cache::IO.lock() else {
                    break;
                };
                match job {
                    Job::Write {
                        epoch,
                        root,
                        directory,
                        key,
                        bytes,
                    } => {
                        if epoch != crate::app_cache::epoch() {
                            continue;
                        }
                        writer.write_disk(&directory, &key, &bytes);
                        writes = writes.wrapping_add(1);
                        if writes == 1 || writes.is_multiple_of(16) {
                            prune_disk(&root);
                        }
                    }
                    Job::Touch { epoch, path } => {
                        if epoch == crate::app_cache::epoch() {
                            touch(&path);
                        }
                    }
                    Job::File {
                        epoch,
                        root,
                        path,
                        bytes,
                    } => {
                        if epoch != crate::app_cache::epoch() {
                            continue;
                        }
                        write_atomic(&path, &bytes);
                        prune_disk(&root);
                    }
                }
            }
        });
        Self { sender }
    }

    pub fn enqueue(&self, root: PathBuf, directory: PathBuf, key: String, bytes: Arc<[u8]>) {
        // A full queue drops expendable disk persistence, not the ready RAM frame.
        match self.sender.try_send(Job::Write {
            epoch: crate::app_cache::epoch(),
            root,
            directory,
            key: key.clone(),
            bytes,
        }) {
            Ok(()) => {}
            Err(std::sync::mpsc::TrySendError::Disconnected(_)) => {
                crate::logging::log_error(
                    "thumbnails",
                    "disk writer channel disconnected, thumbnail persist disabled",
                );
            }
            Err(std::sync::mpsc::TrySendError::Full(_)) => {
                crate::logging::log_warn_throttled(
                    "thumbnails",
                    &format!("disk queue full, dropped thumbnail persist for key {key}"),
                    300,
                );
            }
        }
    }

    pub fn touch(&self, path: PathBuf) {
        let _ = self.sender.try_send(Job::Touch {
            epoch: crate::app_cache::epoch(),
            path,
        });
    }

    /// Storyboard is written once per file, so wait for queue space
    /// rather than dropping the background pass result.
    pub fn store_file(&self, root: PathBuf, path: PathBuf, bytes: Arc<[u8]>) {
        let _ = self.sender.send(Job::File {
            epoch: crate::app_cache::epoch(),
            root,
            path,
            bytes,
        });
    }
}

fn write_atomic(path: &std::path::Path, bytes: &[u8]) {
    let Some(parent) = path.parent() else {
        return;
    };
    if fs::create_dir_all(parent).is_err() {
        return;
    }
    let temporary = path.with_extension("part");
    if fs::write(&temporary, bytes).is_err() {
        let _ = fs::remove_file(&temporary);
        return;
    }
    if fs::rename(&temporary, path).is_err() {
        let _ = fs::remove_file(&temporary);
    }
}
