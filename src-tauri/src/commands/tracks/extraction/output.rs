use crate::commands::fs_atomic::replace_file_atomic;
use std::collections::VecDeque;
use std::ffi::{OsStr, OsString};
use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::io::{AsyncRead, AsyncReadExt};

const STDERR_LIMIT: usize = 64 * 1024;
static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

pub(super) fn ffmpeg_extension(path: &Path) -> Option<&OsStr> {
    path.extension().or_else(|| {
        let suffix = path.file_name()?.to_str()?.strip_prefix('.')?;
        (!suffix.is_empty()).then(|| OsStr::new(suffix))
    })
}

/// Drains the pipe even after reaching the storage limit.
pub(super) async fn read_stderr_tail(mut reader: impl AsyncRead + Unpin) -> String {
    let mut bytes = VecDeque::new();
    let mut chunk = [0; 8192];
    loop {
        let count = match reader.read(&mut chunk).await {
            Ok(0) => break,
            Ok(count) => count,
            Err(error) => {
                crate::logging::log_warn(
                    "tracks::extraction",
                    &format!("Failed to read FFmpeg stderr: {error}"),
                );
                break;
            }
        };
        let excess = (bytes.len() + count).saturating_sub(STDERR_LIMIT);
        bytes.drain(..excess);
        bytes.extend(chunk[..count].iter().copied());
    }
    String::from_utf8_lossy(bytes.make_contiguous()).into_owned()
}

/// A reserved file beside the destination, with the same extension for FFmpeg.
pub(super) struct StagedOutput(PathBuf);

impl StagedOutput {
    pub(super) fn create(target: &Path) -> io::Result<Self> {
        if target.as_os_str().as_encoded_bytes().contains(&0) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Output path contains an embedded NUL",
            ));
        }
        let Some(target_name) = target.file_name() else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Missing output filename",
            ));
        };
        let parent = target
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        fs::create_dir_all(parent)?;
        for _ in 0..32 {
            let counter = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
            let mut name = OsString::from(format!(
                ".lmpv-extract-{}-{counter}.part",
                std::process::id()
            ));
            if let Some(extension) = ffmpeg_extension(target) {
                name.push(".");
                name.push(extension);
            }
            if same_file_name(&name, target_name) {
                continue;
            }
            let path = parent.join(name);
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(_) => return Ok(Self(path)),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
        Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "Could not reserve a temporary output",
        ))
    }

    pub(super) fn path(&self) -> &Path {
        &self.0
    }

    pub(super) fn commit(mut self, target: &Path) -> Result<(), String> {
        replace_file_atomic(&self.0, target)?;
        self.0.clear();
        Ok(())
    }
}

fn same_file_name(left: &OsStr, right: &OsStr) -> bool {
    #[cfg(windows)]
    {
        left.to_string_lossy()
            .trim_end_matches([' ', '.'])
            .eq_ignore_ascii_case(right.to_string_lossy().trim_end_matches([' ', '.']))
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

impl Drop for StagedOutput {
    fn drop(&mut self) {
        if self.0.as_os_str().is_empty() {
            return;
        }
        if let Err(error) = fs::remove_file(&self.0) {
            if error.kind() != io::ErrorKind::NotFound {
                crate::logging::log_warn(
                    "tracks::extraction",
                    &format!(
                        "Failed to clean up temporary output '{}': {error}",
                        self.0.display()
                    ),
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostic_tail_drains_large_non_utf8_output() {
        let mut bytes = vec![b'x'; STDERR_LIMIT * 3];
        bytes.extend_from_slice(b"\xffFinal error");
        let expected = String::from_utf8_lossy(&bytes[bytes.len() - STDERR_LIMIT..]);
        assert_eq!(
            tauri::async_runtime::block_on(read_stderr_tail(bytes.as_slice())),
            expected
        );
    }

    #[test]
    fn staged_output_preserves_destination_on_drop_and_replaces_on_success() {
        let dir = std::env::temp_dir().join(format!(
            "lmpv-export-test-{}-{}",
            std::process::id(),
            NEXT_TEMP.fetch_add(1, Ordering::Relaxed)
        ));
        let target = dir.join(".m4a");
        fs::create_dir_all(&dir).unwrap();
        fs::write(&target, b"existing").unwrap();
        let staged = StagedOutput::create(&target).unwrap();
        let path = staged.path().to_owned();
        assert_eq!(path.extension(), Some(OsStr::new("m4a")));
        fs::write(&path, b"incomplete").unwrap();
        drop(staged);
        assert_eq!(fs::read(&target).unwrap(), b"existing");
        assert!(!path.exists());

        let staged = StagedOutput::create(&target).unwrap();
        fs::write(staged.path(), b"complete").unwrap();
        staged.commit(&target).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"complete");
        fs::remove_file(&target).unwrap();
        fs::remove_dir(&dir).unwrap();
    }

    #[test]
    fn staged_output_rejects_embedded_nul_before_touching_the_filesystem() {
        let target = Path::new("invalid\0name.m4a");
        assert!(
            matches!(StagedOutput::create(target), Err(error) if error.kind() == io::ErrorKind::InvalidInput)
        );
    }
}
