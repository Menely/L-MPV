//! Audio track switch synchronization guard and recovery.
//!
//! Works around upstream libmpv demuxer bugs (#18365 / #18869) where switching
//! audio tracks on Dolby Vision Profile 7 dual-layer MKVs or high-readahead
//! buffers logs `[mkv] can't issue refresh seek`, causing mpv to delay audio
//! playback until playback catches up to the forward read-ahead cursor.

use super::*;
use serde::Deserialize;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Weak};
use std::time::Duration;

const CHECK_DELAYS: [Duration; 2] = [Duration::from_millis(55), Duration::from_millis(65)];
const DESYNC_AHEAD_THRESHOLD_SECS: f64 = 0.45;
const SYNCED_BEHIND_TOLERANCE_SECS: f64 = 2.0;
const MIN_VIDEO_READAHEAD_FOR_RESYNC_SECS: f64 = 0.45;

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct ParsedDemuxerCacheState {
    pub(crate) low_level_seeks: i64,
    pub(crate) cache_duration: f64,
    pub(crate) video_cache_duration: Option<f64>,
    pub(crate) audio_cache_duration: Option<f64>,
    pub(crate) audio_present: bool,
    pub(crate) seekable_ranges: Vec<(f64, f64)>,
}

impl ParsedDemuxerCacheState {
    /// Returns `true` when non-empty cached ranges do not cover `time_pos` and
    /// at least one range starts strictly beyond the desync threshold.
    fn has_future_only_seekable_range(&self, time_pos: f64) -> bool {
        if self.seekable_ranges.is_empty() {
            return false;
        }
        let covers_current = self.seekable_ranges.iter().any(|&(start, end)| {
            start <= time_pos + DESYNC_AHEAD_THRESHOLD_SECS && end >= time_pos - 0.5
        });
        !covers_current
            && self
                .seekable_ranges
                .iter()
                .any(|&(start, _)| start > time_pos + DESYNC_AHEAD_THRESHOLD_SECS)
    }
}

#[derive(Deserialize)]
struct RawDemuxerCacheState {
    #[serde(rename = "debug-low-level-seeks", default)]
    low_level_seeks: i64,
    #[serde(rename = "cache-duration", default)]
    cache_duration: f64,
    #[serde(rename = "ts-per-stream", default)]
    ts_per_stream: Vec<RawStreamCacheEntry>,
    #[serde(rename = "seekable-ranges", default)]
    seekable_ranges: Vec<RawSeekableRange>,
}

#[derive(Deserialize)]
struct RawStreamCacheEntry {
    #[serde(rename = "type", default)]
    stream_type: String,
    #[serde(rename = "cache-duration", default)]
    cache_duration: f64,
}

#[derive(Deserialize)]
struct RawSeekableRange {
    start: f64,
    end: f64,
}

/// Parses mpv's JSON `demuxer-cache-state` property into the fields needed for sync checks.
pub(crate) fn parse_demuxer_cache_state(json: &str) -> Option<ParsedDemuxerCacheState> {
    if json.trim().is_empty() {
        return None;
    }
    let raw: RawDemuxerCacheState = serde_json::from_str(json).ok()?;
    let mut video_cache_duration = None;
    let mut audio_cache_duration = None;
    let mut audio_present = false;

    for stream in raw.ts_per_stream {
        match stream.stream_type.as_str() {
            "video" if video_cache_duration.is_none() => {
                if stream.cache_duration.is_finite() {
                    video_cache_duration = Some(stream.cache_duration.max(0.0));
                }
            }
            "audio" => {
                audio_present = true;
                if audio_cache_duration.is_none() && stream.cache_duration.is_finite() {
                    audio_cache_duration = Some(stream.cache_duration.max(0.0));
                }
            }
            _ => {}
        }
    }

    let seekable_ranges = raw
        .seekable_ranges
        .into_iter()
        .filter(|range| range.start.is_finite() && range.end.is_finite() && range.end >= range.start)
        .map(|range| (range.start, range.end))
        .collect();

    Some(ParsedDemuxerCacheState {
        low_level_seeks: raw.low_level_seeks,
        cache_duration: if raw.cache_duration.is_finite() {
            raw.cache_duration.max(0.0)
        } else {
            0.0
        },
        video_cache_duration,
        audio_cache_duration,
        audio_present,
        seekable_ranges,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct AudioSyncProbe {
    pub(crate) expected_path: String,
    pub(crate) observed_path: String,
    pub(crate) target_aid: String,
    pub(crate) observed_aid: String,
    pub(crate) pre_low_level_seeks: Option<i64>,
    pub(crate) seekable: bool,
    pub(crate) paused: bool,
    pub(crate) seeking: bool,
    pub(crate) paused_for_cache: bool,
    pub(crate) eof_reached: bool,
    pub(crate) has_video: bool,
    pub(crate) external_audio: bool,
    pub(crate) time_pos: Option<f64>,
    pub(crate) audio_pts: Option<f64>,
    pub(crate) cache: ParsedDemuxerCacheState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AudioSyncDecision {
    /// Switch was superseded or no longer applies; stop monitoring.
    Abort,
    /// Audio track is already synced or requires no seek recovery.
    Healthy,
    /// Decoder/demuxer state is still transitioning; check at the next delay.
    Defer,
    /// Native refresh seek failed and read-ahead is blocking audio start; issue exact resync seek.
    ResyncSeek,
}

/// Evaluates whether an embedded audio track switch needs an explicit `seek 0 relative+exact`.
pub(crate) fn evaluate_audio_switch_sync(
    probe: &AudioSyncProbe,
    allow_missing_audio_pts_trigger: bool,
) -> AudioSyncDecision {
    if !super::track_queries::video_paths_match(&probe.expected_path, &probe.observed_path)
        || probe.observed_aid.trim() != probe.target_aid.trim()
        || !probe.seekable
        || probe.eof_reached
        || !probe.has_video
        || probe.external_audio
    {
        return AudioSyncDecision::Abort;
    }

    if probe.seeking || probe.paused_for_cache {
        return AudioSyncDecision::Defer;
    }

    let Some(time_pos) = probe.time_pos.filter(|pos| pos.is_finite() && *pos >= 0.0) else {
        return AudioSyncDecision::Abort;
    };

    if probe
        .pre_low_level_seeks
        .is_some_and(|pre| probe.cache.low_level_seeks > pre)
    {
        return AudioSyncDecision::Healthy;
    }

    if probe.cache.has_future_only_seekable_range(time_pos) {
        return AudioSyncDecision::ResyncSeek;
    }

    if let Some(audio_pts) = probe.audio_pts.filter(|pts| pts.is_finite()) {
        if audio_pts > time_pos + DESYNC_AHEAD_THRESHOLD_SECS {
            return AudioSyncDecision::ResyncSeek;
        }
        if audio_pts >= time_pos - SYNCED_BEHIND_TOLERANCE_SECS {
            return AudioSyncDecision::Healthy;
        }
        return if allow_missing_audio_pts_trigger {
            AudioSyncDecision::Healthy
        } else {
            AudioSyncDecision::Defer
        };
    }

    let video_ahead = probe
        .cache
        .video_cache_duration
        .unwrap_or(probe.cache.cache_duration);
    if video_ahead <= MIN_VIDEO_READAHEAD_FOR_RESYNC_SECS {
        return AudioSyncDecision::Healthy;
    }

    if !allow_missing_audio_pts_trigger {
        return AudioSyncDecision::Defer;
    }

    if !probe.paused
        || time_pos >= 0.05
        || !probe.cache.audio_present
        || probe.cache.audio_cache_duration.is_some_and(|dur| dur <= 0.0)
    {
        AudioSyncDecision::ResyncSeek
    } else {
        AudioSyncDecision::Healthy
    }
}

struct PendingAudioSwitchMonitor {
    generation: u64,
    initial_path: String,
    target_aid: String,
    pre_low_level_seeks: Option<i64>,
}

impl MpvManager {
    /// Cancels any pending post-switch audio resync verification.
    pub fn cancel_pending_audio_sync(&self) {
        self.audio_switch_generation
            .fetch_add(1, Ordering::SeqCst);
    }

    /// Switches to `track_id` (`<= 0` disables audio) and recovers automatically if
    /// libmpv fails to issue an internal demuxer refresh seek.
    pub fn set_audio_track_synced(self: &Arc<Self>, track_id: i64) -> Result<(), String> {
        if track_id <= 0 {
            self.set_aid_string_synced("no")
        } else {
            self.set_aid_string_synced(&track_id.to_string())
        }
    }

    /// Switches mpv's `aid` property by string (`"no"` or numeric track ID) and
    /// spawns a short background verification when switching to an embedded stream
    /// did not trigger a native demuxer refresh seek.
    pub fn set_aid_string_synced(self: &Arc<Self>, aid_value: &str) -> Result<(), String> {
        let target_aid = aid_value.trim();
        let normalized_aid = if target_aid.is_empty() { "no" } else { target_aid };
        let generation = self
            .audio_switch_generation
            .fetch_add(1, Ordering::SeqCst)
            + 1;

        if normalized_aid == "no" {
            return self.set_property_string("aid", "no");
        }

        let pending = self.with_handle(|handle| unsafe {
            let pre_aid = Self::get_string_raw(&self.api, handle, c"aid");
            let pre_cache_json = Self::get_string_raw(&self.api, handle, c"demuxer-cache-state");
            let pre_low_level_seeks = parse_demuxer_cache_state(&pre_cache_json)
                .map(|state| state.low_level_seeks);

            let c_name = CString::new("aid").map_err(|e| format!("Invalid property name: {e}"))?;
            let c_value =
                CString::new(normalized_aid).map_err(|e| format!("Invalid track ID: {e}"))?;
            let err = (self.api.set_property_string)(handle, c_name.as_ptr(), c_value.as_ptr());
            if err < 0 {
                return Err(format!("Failed to set property 'aid': code {err}"));
            }

            if pre_aid.trim() == normalized_aid {
                return Ok(None);
            }

            let path = Self::get_string_raw(&self.api, handle, c"path");
            let vid = Self::get_string_raw(&self.api, handle, c"vid");
            let seekable = Self::get_flag_raw(&self.api, handle, c"seekable");
            let external_audio = Self::property_string_equals_raw(
                &self.api,
                handle,
                c"current-tracks/audio/external",
                b"yes",
            );
            let has_video = !vid.trim().is_empty() && vid.trim() != "no";

            if path.is_empty() || !seekable || !has_video || external_audio {
                return Ok(None);
            }

            let post_cache_json = Self::get_string_raw(&self.api, handle, c"demuxer-cache-state");
            let refreshed = pre_low_level_seeks.is_some_and(|pre| {
                parse_demuxer_cache_state(&post_cache_json)
                    .is_some_and(|post| post.low_level_seeks > pre)
            });
            if refreshed {
                return Ok(None);
            }

            Ok(Some(PendingAudioSwitchMonitor {
                generation,
                initial_path: path,
                target_aid: normalized_aid.to_string(),
                pre_low_level_seeks,
            }))
        })?;

        if let Some(monitor) = pending {
            Self::spawn_audio_sync_monitor(Arc::downgrade(self), monitor);
        }
        Ok(())
    }

    fn spawn_audio_sync_monitor(weak_mpv: Weak<Self>, monitor: PendingAudioSwitchMonitor) {
        let aid = monitor.target_aid.clone();
        if let Err(err) = std::thread::Builder::new()
            .name("lmpv-audio-sync".to_string())
            .spawn(move || {
                for (attempt, delay) in CHECK_DELAYS.iter().enumerate() {
                    std::thread::sleep(*delay);
                    let Some(mpv) = weak_mpv.upgrade() else {
                        return;
                    };
                    if mpv.audio_switch_generation.load(Ordering::SeqCst) != monitor.generation {
                        return;
                    }
                    let allow_missing_pts = attempt + 1 >= CHECK_DELAYS.len();
                    let decision = mpv.evaluate_and_recover_audio_switch(&monitor, allow_missing_pts);
                    match decision {
                        AudioSyncDecision::Abort
                        | AudioSyncDecision::Healthy
                        | AudioSyncDecision::ResyncSeek => return,
                        AudioSyncDecision::Defer => continue,
                    }
                }
            })
        {
            crate::logging::log_warn(
                "audio_sync",
                &format!("Failed to spawn audio sync monitor for aid={aid}: {err}"),
            );
        }
    }

    fn evaluate_and_recover_audio_switch(
        &self,
        monitor: &PendingAudioSwitchMonitor,
        allow_missing_audio_pts_trigger: bool,
    ) -> AudioSyncDecision {
        let outcome = self.with_handle(|handle| unsafe {
            let vid = Self::get_string_raw(&self.api, handle, c"vid");
            let cache_json = Self::get_string_raw(&self.api, handle, c"demuxer-cache-state");
            let probe = AudioSyncProbe {
                expected_path: monitor.initial_path.clone(),
                observed_path: Self::get_string_raw(&self.api, handle, c"path"),
                target_aid: monitor.target_aid.clone(),
                observed_aid: Self::get_string_raw(&self.api, handle, c"aid"),
                pre_low_level_seeks: monitor.pre_low_level_seeks,
                seekable: Self::get_flag_raw(&self.api, handle, c"seekable"),
                paused: Self::get_flag_raw(&self.api, handle, c"pause"),
                seeking: Self::get_flag_raw(&self.api, handle, c"seeking"),
                paused_for_cache: Self::get_flag_raw(&self.api, handle, c"paused-for-cache"),
                eof_reached: Self::get_flag_raw(&self.api, handle, c"eof-reached"),
                has_video: !vid.trim().is_empty() && vid.trim() != "no",
                external_audio: Self::property_string_equals_raw(
                    &self.api,
                    handle,
                    c"current-tracks/audio/external",
                    b"yes",
                ),
                time_pos: Self::get_double_opt_raw(&self.api, handle, c"time-pos"),
                audio_pts: Self::get_double_opt_raw(&self.api, handle, c"audio-pts"),
                cache: parse_demuxer_cache_state(&cache_json).unwrap_or_default(),
            };

            let decision = evaluate_audio_switch_sync(&probe, allow_missing_audio_pts_trigger);
            if decision == AudioSyncDecision::ResyncSeek {
                Self::issue_resync_seek_raw(&self.api, handle, &monitor.target_aid);
            }
            Ok(decision)
        });

        outcome.unwrap_or(AudioSyncDecision::Abort)
    }

    unsafe fn issue_resync_seek_raw(
        api: &MpvApi,
        handle: *mut MpvHandle,
        target_aid: &str,
    ) -> bool {
        if let Ok(c_seek) = CString::new("seek 0 relative+exact") {
            let err = (api.command_string)(handle, c_seek.as_ptr());
            if err < 0 {
                crate::logging::log_warn(
                    "audio_sync",
                    &format!(
                        "Fallback exact resync seek failed for aid={}: code {}",
                        target_aid, err
                    ),
                );
                return false;
            }
            return true;
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn sample_probe() -> AudioSyncProbe {
        AudioSyncProbe {
            expected_path: "D:/Movies/Thunderbolts.mkv".to_string(),
            observed_path: "D:/Movies/Thunderbolts.mkv".to_string(),
            target_aid: "3".to_string(),
            observed_aid: "3".to_string(),
            pre_low_level_seeks: Some(0),
            seekable: true,
            paused: false,
            seeking: false,
            paused_for_cache: false,
            eof_reached: false,
            has_video: true,
            external_audio: false,
            time_pos: Some(771.688),
            audio_pts: None,
            cache: ParsedDemuxerCacheState {
                low_level_seeks: 0,
                cache_duration: 10.2,
                video_cache_duration: Some(10.2),
                audio_cache_duration: Some(0.0),
                audio_present: false,
                seekable_ranges: Vec::new(),
            },
        }
    }

    #[test]
    fn parse_demuxer_cache_state_extracts_streams_and_seekable_range() {
        let json = r#"{
            "cache-duration": 15.917,
            "debug-low-level-seeks": 1,
            "ts-per-stream": [
                {"type": "video", "cache-duration": 15.917, "reader-pts": 3.708},
                {"type": "audio", "cache-duration": 16.256, "reader-pts": 3.354}
            ],
            "seekable-ranges": [{"start": 0.0, "end": 10.375}]
        }"#;
        let parsed = parse_demuxer_cache_state(json).expect("valid cache JSON");
        assert_eq!(parsed.low_level_seeks, 1);
        assert_eq!(parsed.cache_duration, 15.917);
        assert_eq!(parsed.video_cache_duration, Some(15.917));
        assert_eq!(parsed.audio_cache_duration, Some(16.256));
        assert!(parsed.audio_present);
        assert_eq!(parsed.seekable_ranges, vec![(0.0, 10.375)]);
    }

    #[test]
    fn dv_profile7_stuck_seekable_range_triggers_resync_immediately() {
        let mut probe = sample_probe();
        probe.cache.seekable_ranges = vec![(781.888, 783.992)];
        assert_eq!(
            evaluate_audio_switch_sync(&probe, false),
            AudioSyncDecision::ResyncSeek
        );
    }

    #[test]
    fn disjoint_seekable_ranges_detect_gap_without_false_positive_when_covered() {
        let mut uncovered = sample_probe();
        uncovered.cache.seekable_ranges = vec![(0.0, 10.0), (781.888, 783.992)];
        assert_eq!(
            evaluate_audio_switch_sync(&uncovered, false),
            AudioSyncDecision::ResyncSeek
        );

        let mut covered = sample_probe();
        covered.cache.seekable_ranges = vec![(0.0, 10.0), (770.0, 783.992)];
        assert_eq!(
            evaluate_audio_switch_sync(&covered, false),
            AudioSyncDecision::Defer
        );
    }

    #[test]
    fn unknown_pre_seek_counter_does_not_mask_stuck_switch() {
        let mut probe = sample_probe();
        probe.pre_low_level_seeks = None;
        probe.cache.low_level_seeks = 5;
        probe.cache.seekable_ranges = vec![(781.888, 783.992)];
        assert_eq!(
            evaluate_audio_switch_sync(&probe, false),
            AudioSyncDecision::ResyncSeek
        );
    }

    #[test]
    fn too_many_packets_with_missing_audio_pts_recovers_on_second_check() {
        let probe = sample_probe();
        assert_eq!(
            evaluate_audio_switch_sync(&probe, false),
            AudioSyncDecision::Defer
        );
        assert_eq!(
            evaluate_audio_switch_sync(&probe, true),
            AudioSyncDecision::ResyncSeek
        );
    }

    #[test]
    fn synced_dynaudnorm_and_paused_audio_stay_healthy_without_extra_seek() {
        let mut probe = sample_probe();
        probe.audio_pts = Some(771.65);
        assert_eq!(
            evaluate_audio_switch_sync(&probe, true),
            AudioSyncDecision::Healthy
        );

        probe.paused = true;
        probe.audio_pts = Some(771.50);
        assert_eq!(
            evaluate_audio_switch_sync(&probe, true),
            AudioSyncDecision::Healthy
        );
    }

    #[test]
    fn native_refresh_seek_increment_marks_switch_healthy() {
        let mut probe = sample_probe();
        probe.cache.low_level_seeks = 1;
        assert_eq!(
            evaluate_audio_switch_sync(&probe, true),
            AudioSyncDecision::Healthy
        );
    }

    #[test]
    fn future_audio_pts_triggers_resync() {
        let mut probe = sample_probe();
        probe.audio_pts = Some(781.888);
        assert_eq!(
            evaluate_audio_switch_sync(&probe, false),
            AudioSyncDecision::ResyncSeek
        );
    }

    #[test]
    fn external_audio_and_superseded_path_or_aid_abort_safely() {
        let mut ext = sample_probe();
        ext.external_audio = true;
        assert_eq!(evaluate_audio_switch_sync(&ext, true), AudioSyncDecision::Abort);

        let mut changed_track = sample_probe();
        changed_track.observed_aid = "4".to_string();
        assert_eq!(
            evaluate_audio_switch_sync(&changed_track, true),
            AudioSyncDecision::Abort
        );

        let mut changed_file = sample_probe();
        changed_file.observed_path = "D:/Movies/Other.mkv".to_string();
        assert_eq!(
            evaluate_audio_switch_sync(&changed_file, true),
            AudioSyncDecision::Abort
        );
    }

    #[test]
    fn paused_without_audio_packets_also_recovers_when_video_buffer_is_ahead() {
        let mut probe = sample_probe();
        probe.paused = true;
        probe.audio_pts = None;
        probe.cache.audio_present = false;
        assert_eq!(
            evaluate_audio_switch_sync(&probe, false),
            AudioSyncDecision::Defer
        );
        assert_eq!(
            evaluate_audio_switch_sync(&probe, true),
            AudioSyncDecision::ResyncSeek
        );
    }

    #[test]
    fn live_libmpv_audio_switch_and_resync_keep_audio_pts_aligned() {
        let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let bin_dir = manifest.join("binaries");
        let ffmpeg = bin_dir.join("ffmpeg.exe");
        let dll_dir = [manifest.clone(), bin_dir]
            .into_iter()
            .find(|dir| dir.join("libmpv-2.dll").exists());
        let Some(dll_dir) = dll_dir else { return };
        if !ffmpeg.is_file() {
            return;
        }

        let root = std::env::temp_dir().join(format!("lmpv-audio-sync-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();

        let media_path = root.join("multi_audio.mkv");
        let status = std::process::Command::new(&ffmpeg)
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=640x360:rate=24:duration=8",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:sample_rate=48000:duration=8",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=660:sample_rate=48000:duration=8",
                "-map",
                "0:v",
                "-map",
                "1:a",
                "-map",
                "2:a",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-c:a",
                "ac3",
            ])
            .arg(&media_path)
            .status()
            .unwrap();
        assert!(status.success(), "ffmpeg test mux failed");

        let _ = std::fs::remove_file(root.join("libmpv-2.dll"));
        if std::fs::hard_link(dll_dir.join("libmpv-2.dll"), root.join("libmpv-2.dll")).is_err() {
            std::fs::copy(dll_dir.join("libmpv-2.dll"), root.join("libmpv-2.dll")).unwrap();
        }

        let mgr = Arc::new(
            MpvManager::new(&root, &crate::commands::AppSettings::default()).unwrap(),
        );
        mgr.set_property_string("vo", "null").unwrap();
        mgr.set_property_string("ao", "null").unwrap();

        let media_str = media_path.to_string_lossy().replace('\\', "/");
        mgr.command(&format!("loadfile \"{media_str}\"")).unwrap();

        let mut ready = false;
        for _ in 0..80 {
            if mgr.get_property_double("time-pos").is_ok_and(|pos| pos >= 1.5) {
                ready = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(ready, "test media never reached 1.5s");

        // Switch playing track and verify aid + audio-pts stay aligned.
        mgr.set_audio_track_synced(2).unwrap();
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(mgr.get_property_string("aid").unwrap(), "2");
        let pos = mgr.get_property_double("time-pos").unwrap();
        let audio_pts = mgr.get_property_double("audio-pts").unwrap();
        assert!(
            (audio_pts - pos).abs() < 0.75,
            "playing switch desynced: pos={pos}, audio-pts={audio_pts}"
        );

        // Disable audio, then switch while paused and unpause.
        mgr.set_audio_track_synced(0).unwrap();
        assert_eq!(mgr.get_property_string("aid").unwrap(), "no");
        mgr.set_property_string("pause", "yes").unwrap();
        mgr.set_audio_track_synced(1).unwrap();
        std::thread::sleep(Duration::from_millis(160));
        assert_eq!(mgr.get_property_string("aid").unwrap(), "1");
        assert!(mgr.get_property_bool("pause").unwrap());

        mgr.set_property_string("pause", "no").unwrap();
        std::thread::sleep(Duration::from_millis(200));
        let pos_after = mgr.get_property_double("time-pos").unwrap();
        let audio_pts_after = mgr.get_property_double("audio-pts").unwrap();
        assert!(
            (audio_pts_after - pos_after).abs() < 0.75,
            "resumed paused switch desynced: pos={pos_after}, audio-pts={audio_pts_after}"
        );

        // Verify fallback resync seek command path succeeds cleanly on live libmpv.
        let seek_ok = mgr
            .with_handle(|handle| Ok(unsafe { MpvManager::issue_resync_seek_raw(&mgr.api, handle, "1") }))
            .unwrap();
        assert!(seek_ok, "live resync seek command failed");
        std::thread::sleep(Duration::from_millis(180));
        let recovered_pts = mgr.get_property_double("audio-pts").unwrap();
        let recovered_pos = mgr.get_property_double("time-pos").unwrap();
        assert!(
            (recovered_pts - recovered_pos).abs() < 0.75,
            "resync seek desynced: pos={recovered_pos}, audio-pts={recovered_pts}"
        );

        drop(mgr);
        let _ = std::fs::remove_dir_all(&root);
    }
}
