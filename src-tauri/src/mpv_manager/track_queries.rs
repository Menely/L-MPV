//! Track and state queries: dimensions, playback snapshot, tracks, subtitles.

use super::*;

/// Status of the configured video output.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VideoOutputStatus {
    /// Actual video output width after filters and aspect ratio correction.
    pub width: i64,
    /// Actual video output height after filters and aspect ratio correction.
    pub height: i64,
    /// Raw encoded video stream width (`video-params/w` / `width`) without SAR or filter scaling.
    pub source_width: i64,
    /// Raw encoded video stream height (`video-params/h` / `height`) without SAR or filter scaling.
    pub source_height: i64,
    /// Whether a video track exists in the track list (`None` — list is still empty).
    pub video_track: Option<bool>,
    /// Whether a video track is selected (`vid` is not `no`).
    pub has_video: bool,
    /// Whether the dimensions belong to the expected file and the video output is ready.
    pub ready: bool,
}

pub(crate) fn positive_video_dimension(value: f64) -> i64 {
    if value.is_finite() && value > 0.0 {
        value.round() as i64
    } else {
        0
    }
}

pub(crate) fn video_paths_match(expected_path: &str, observed_path: &str) -> bool {
    let norm_expected = expected_path.replace('\\', "/");
    let norm_observed = observed_path.replace('\\', "/");
    !norm_expected.trim().is_empty()
        && norm_observed.trim().eq_ignore_ascii_case(norm_expected.trim())
}

pub(crate) fn video_output_status_from_properties(
    expected_path: &str,
    observed_path: &str,
    video_track_present: Option<bool>,
    video_track: &str,
    output_width: f64,
    output_height: f64,
    source_width: i64,
    source_height: i64,
) -> VideoOutputStatus {
    let normalized_track = video_track.trim();
    let has_video =
        !normalized_track.is_empty() && normalized_track != "no";
    let path_matches = video_paths_match(expected_path, observed_path);
    let width = positive_video_dimension(output_width);
    let height = positive_video_dimension(output_height);
    let (src_w, src_h) = if path_matches && source_width > 0 && source_height > 0 {
        (source_width, source_height)
    } else {
        (0, 0)
    };
    VideoOutputStatus {
        width,
        height,
        source_width: src_w,
        source_height: src_h,
        video_track: video_track_present,
        has_video,
        ready: path_matches
            && video_track_present == Some(true)
            && has_video
            && width > 0
            && height > 0,
    }
}

/// Safe wrapper around the mpv context.
#[derive(Clone, Default)]
pub(crate) struct CachedTrackInfo {
    path: String,
    count: i64,
    video_present: Option<bool>,
}

impl MpvManager {
    pub fn video_output_status_for(
        &self,
        expected_path: &str,
    ) -> VideoOutputStatus {
        self.with_handle(|handle| unsafe {
            let video_track_present =
                Self::video_track_present_raw(&self.api, handle);
            let observed_path =
                Self::get_string_raw(&self.api, handle, c"path");
            let mut vid_buf = [0u8; 32];
            let video_track = Self::get_property_str_buf_raw(
                &self.api,
                handle,
                c"vid",
                &mut vid_buf,
            );
            let (output_width, output_height) =
                Self::resolve_video_output_dimensions(&self.api, handle);
            let (source_width, source_height) =
                Self::resolve_video_source_dimensions(&self.api, handle);
            Ok(video_output_status_from_properties(
                expected_path,
                &observed_path,
                video_track_present,
                video_track,
                output_width,
                output_height,
                source_width,
                source_height,
            ))
        })
        .unwrap_or(VideoOutputStatus {
            width: 0,
            height: 0,
            source_width: 0,
            source_height: 0,
            video_track: None,
            has_video: false,
            ready: false,
        })
    }

    /// Resolves the actual geometric dimensions of the video output.
    ///
    /// Priority is strictly oriented toward video output (VO):
    /// 1. `dwidth` / `dheight` — real video output dimensions accounting for SAR/DAR,
    ///    aspect ratio, filters, and video rotation;
    /// 2. `video-out-params/dw` / `dh` — active video output parameters;
    /// 3. `video-params/dw` / `dh` — decoded video stream dimensions;
    /// 4. `video-params/w` / `h` — source encoded dimensions;
    /// 5. `width` / `height` — demuxer container metadata.
    ///
    /// When `dwidth` is not yet available during VO initialization, but the video
    /// has a rotation metadata tag (90° / 270°), width and height are swapped
    /// to prevent window orientation inversion.
    #[inline]
    pub(super) unsafe fn resolve_video_output_dimensions(api: &MpvApi, handle: *mut MpvHandle) -> (f64, f64) {
        let mut width = Self::get_double_raw(api, handle, c"dwidth");
        let mut height = Self::get_double_raw(api, handle, c"dheight");

        if width <= 0.0 || height <= 0.0 {
            width = Self::get_double_raw(api, handle, c"video-out-params/dw");
            height = Self::get_double_raw(api, handle, c"video-out-params/dh");

            if width <= 0.0 || height <= 0.0 {
                width = Self::get_double_raw(api, handle, c"video-params/dw");
                height = Self::get_double_raw(api, handle, c"video-params/dh");

                if width <= 0.0 || height <= 0.0 {
                    width = Self::get_double_raw(api, handle, c"video-params/w");
                    height = Self::get_double_raw(api, handle, c"video-params/h");

                    if width <= 0.0 || height <= 0.0 {
                        width = Self::get_double_raw(api, handle, c"width");
                        height = Self::get_double_raw(api, handle, c"height");
                    }
                }

                // Adjust orientation for rotated video stream
                if width > 0.0 && height > 0.0 {
                    let rotate = Self::get_double_raw(api, handle, c"video-params/rotate") as i64;
                    if rotate == 90 || rotate == 270 {
                        std::mem::swap(&mut width, &mut height);
                    }
                }
            }
        }

        (width, height)
    }

    /// Resolves the raw encoded video stream dimensions (without SAR/DAR scaling,
    /// aspect overrides, video filters such as AI upscaling, or rotation swaps).
    #[inline]
    pub(super) unsafe fn resolve_video_source_dimensions(api: &MpvApi, handle: *mut MpvHandle) -> (i64, i64) {
        let mut width = Self::get_double_raw(api, handle, c"video-params/w");
        let mut height = Self::get_double_raw(api, handle, c"video-params/h");

        if width <= 0.0 || height <= 0.0 {
            width = Self::get_double_raw(api, handle, c"width");
            height = Self::get_double_raw(api, handle, c"height");
        }

        (
            positive_video_dimension(width),
            positive_video_dimension(height),
        )
    }

    /// Checks whether at least one video track is present in the container without allocations.
    /// Uses static C-strings for typical indices and a stack buffer.
    pub(super) unsafe fn video_track_present_raw(
        api: &MpvApi,
        handle: *mut MpvHandle,
    ) -> Option<bool> {
        let track_count =
            Self::get_double_raw(api, handle, c"track-list/count");
        if !track_count.is_finite() || track_count < 0.0 {
            return None;
        }
        let count = (track_count as i64).min(256);
        if count == 0 {
            return None;
        }
        for index in 0..count {
            let is_video = if let Some(&name) =
                Self::STATIC_TRACK_TYPES.get(index as usize)
            {
                Self::property_string_equals_raw(
                    api,
                    handle,
                    name,
                    b"video",
                )
            } else {
                let mut buf = [0u8; 32];
                let mut cursor = std::io::Cursor::new(&mut buf[..]);
                if write!(cursor, "track-list/{index}/type\0").is_err() {
                    false
                } else {
                    match CStr::from_bytes_until_nul(&buf) {
                        Ok(c_name) => Self::property_string_equals_raw(
                            api,
                            handle,
                            c_name,
                            b"video",
                        ),
                        Err(_) => false,
                    }
                }
            };
            if is_video {
                return Some(true);
            }
        }
        Some(false)
    }

    /// Batch-collects dynamic player state under a single mutex lock
    /// using static C-strings without repeated locks or extra allocations.
    pub fn get_playback_state_snapshot(
        &self,
    ) -> Result<crate::commands::PlaybackState, String> {
        self.with_handle(|handle| unsafe {
            let path = Self::get_string_raw(&self.api, handle, c"path");
            let position = Self::get_double_raw(&self.api, handle, c"time-pos");
            let duration = Self::get_double_raw(&self.api, handle, c"duration");
            let frame = Self::get_double_raw(
                &self.api,
                handle,
                c"estimated-frame-number",
            ) as i64;
            let paused_flag = Self::get_flag_raw(&self.api, handle, c"pause");
            let eof_reached = Self::get_flag_raw(&self.api, handle, c"eof-reached");
            let paused = paused_flag || eof_reached;
            let speed_raw = Self::get_double_raw(&self.api, handle, c"speed");
            let speed = if speed_raw <= 0.0 { 1.0 } else { speed_raw };
            let volume = Self::get_double_raw(&self.api, handle, c"volume");

            // aid/sid/vid are cheap (1 FFI each) and change on track switch
            // with the same count — read on every tick.
            // Expensive video_present scan (up to 256 FFI) is cached by (path, count).
            let track_count = Self::get_double_raw(
                &self.api,
                handle,
                c"track-list/count",
            ) as i64;
            let current_aid = Self::get_string_raw(&self.api, handle, c"aid");
            let current_sid = Self::get_string_raw(&self.api, handle, c"sid");
            let current_vid = Self::get_string_raw(&self.api, handle, c"vid");

            let audio_bitrate = if current_aid == "no" {
                0.0
            } else {
                let ab = Self::get_double_raw(&self.api, handle, c"audio-bitrate");
                if ab > 0.0 {
                    ab
                } else {
                    Self::get_double_raw(&self.api, handle, c"packet-audio-bitrate")
                }
            };

            let vb = Self::get_double_raw(&self.api, handle, c"video-bitrate");
            let video_bitrate = if vb > 0.0 {
                vb
            } else {
                Self::get_double_raw(&self.api, handle, c"packet-video-bitrate")
            };

            let dropped_frames = Self::get_double_raw(
                &self.api,
                handle,
                c"vo-delayed-frame-count",
            ) as i64;
            let stream_pos = Self::get_double_raw(&self.api, handle, c"stream-pos");
            let video_track_present = self
                .track_cache
                .lock()
                .ok()
                .and_then(|guard| {
                    guard.as_ref().and_then(|cached| {
                        if cached.path == path && cached.count == track_count {
                            Some(cached.video_present)
                        } else {
                            None
                        }
                    })
                })
                .unwrap_or_else(|| {
                    let present = Self::video_track_present_raw(&self.api, handle);
                    if let Ok(mut guard) = self.track_cache.lock() {
                        *guard = Some(CachedTrackInfo {
                            path: path.clone(),
                            count: track_count,
                            video_present: present,
                        });
                    }
                    present
                });
            let mut vid_buf = [0u8; 32];
            let video_track = Self::get_property_str_buf_raw(
                &self.api,
                handle,
                c"vid",
                &mut vid_buf,
            );
            let (output_width, output_height) =
                Self::resolve_video_output_dimensions(&self.api, handle);
            let (source_width, source_height) =
                Self::resolve_video_source_dimensions(&self.api, handle);
            let output_status = video_output_status_from_properties(
                &path,
                &path,
                video_track_present,
                video_track,
                output_width,
                output_height,
                source_width,
                source_height,
            );

            Ok(crate::commands::PlaybackState {
                position,
                duration,
                frame,
                paused,
                speed,
                volume,
                audio_bitrate,
                video_bitrate,
                dropped_frames,
                stream_pos,
                path,
                video_width: output_status.width,
                video_height: output_status.height,
                source_video_width: output_status.source_width,
                source_video_height: output_status.source_height,
                video_track: output_status.video_track,
                has_video: output_status.has_video,
                video_ready: output_status.ready,
                current_aid,
                current_sid,
                current_vid,
                track_count,
                eof_reached,
            })
        })
    }

    /// Batch-collects all available media tracks under a single mutex
    /// lock using direct libmpv FFI calls without repeated locking.
    /// Checks whether an MP4/MOV stream handler name is a default technical placeholder.
    #[inline]
    pub(super) fn is_generic_handler_name(name: &str) -> bool {
        let lower = name.trim().to_ascii_lowercase();
        matches!(
            lower.as_str(),
            "" | "soundhandler"
                | "videohandler"
                | "subtitlehandler"
                | "soundmediahandler"
                | "videomediahandler"
                | "textmediahandler"
                | "subtitlemediahandler"
                | "core media audio"
                | "core media video"
                | "core media subtitle"
                | "gpac iso audio handler"
                | "gpac iso video handler"
                | "gpac subtitle handler"
                | "mainconcept mp4 sound media handler"
                | "mainconcept mp4 video media handler"
                | "iso media file produced by google, inc."
        )
    }

    /// Reads a track string property (`track-list/{index}/{suffix}`) without allocating the key name.
    #[inline]
    pub(super) unsafe fn get_track_prop_string_raw(
        api: &MpvApi,
        handle: *mut MpvHandle,
        index: i64,
        suffix: &str,
        buf: &mut [u8; 64],
    ) -> String {
        let mut cur = std::io::Cursor::new(&mut buf[..]);
        if write!(cur, "track-list/{index}/{suffix}\0").is_ok() {
            if let Ok(c_name) = CStr::from_bytes_until_nul(buf) {
                return Self::get_string_raw(api, handle, c_name);
            }
        }
        String::new()
    }

    /// Reads a track integer property (`track-list/{index}/{suffix}`) without allocating the key name.
    #[inline]
    pub(super) unsafe fn get_track_prop_int_raw(
        api: &MpvApi,
        handle: *mut MpvHandle,
        index: i64,
        suffix: &str,
        buf: &mut [u8; 64],
    ) -> Option<i64> {
        let mut cur = std::io::Cursor::new(&mut buf[..]);
        if write!(cur, "track-list/{index}/{suffix}\0").is_ok() {
            if let Ok(c_name) = CStr::from_bytes_until_nul(buf) {
                return Self::get_int_opt_raw(api, handle, c_name);
            }
        }
        None
    }

    /// Checks equality of a track string property against a byte slice without heap allocations.
    #[inline]
    pub(super) unsafe fn track_prop_equals_raw(
        api: &MpvApi,
        handle: *mut MpvHandle,
        index: i64,
        suffix: &str,
        expected: &[u8],
        buf: &mut [u8; 64],
    ) -> bool {
        let mut cur = std::io::Cursor::new(&mut buf[..]);
        if write!(cur, "track-list/{index}/{suffix}\0").is_ok() {
            if let Ok(c_name) = CStr::from_bytes_until_nul(buf) {
                return Self::property_string_equals_raw(api, handle, c_name, expected);
            }
        }
        false
    }

    /// Cascading track title extraction for MKV, MP4, MOV, and WebM.
    ///
    /// 1. `track-list/{i}/title` — direct title property (MKV and streams with a standard title tag).
    /// 2. `track-list/{i}/metadata/name` — QuickTime/MP4 `udta/name` atom (FFmpeg stream metadata "name").
    /// 3. `track-list/{i}/metadata/title` — custom "title" tag in nested metadata.
    /// 4. `track-list/{i}/metadata/handler_name` — hdlr track descriptor (MP4Box, HandBrake), excluding system defaults.
    pub(super) unsafe fn resolve_track_title_raw(
        api: &MpvApi,
        handle: *mut MpvHandle,
        index: i64,
        buf: &mut [u8; 64],
    ) -> String {
        let direct_title = Self::get_track_prop_string_raw(api, handle, index, "title", buf);
        if !direct_title.trim().is_empty() {
            return direct_title;
        }

        let meta_name = Self::get_track_prop_string_raw(api, handle, index, "metadata/name", buf);
        if !meta_name.trim().is_empty() {
            return meta_name;
        }

        let meta_title = Self::get_track_prop_string_raw(api, handle, index, "metadata/title", buf);
        if !meta_title.trim().is_empty() {
            return meta_title;
        }

        let handler_name = Self::get_track_prop_string_raw(api, handle, index, "metadata/handler_name", buf);
        if !Self::is_generic_handler_name(&handler_name) {
            return handler_name;
        }

        String::new()
    }

    pub fn get_tracks_snapshot(
        &self,
    ) -> Result<Vec<crate::commands::TrackInfo>, String> {
        self.with_handle(|handle| unsafe {
            let current_aid = Self::get_string_raw(&self.api, handle, c"aid");
            let current_sid = Self::get_string_raw(&self.api, handle, c"sid");
            let current_vid = Self::get_string_raw(&self.api, handle, c"vid");
            let count_raw = Self::get_double_raw(
                &self.api,
                handle,
                c"track-list/count",
            );
            let count = if count_raw > 0.0 {
                (count_raw as i64).min(256)
            } else {
                0
            };
            let mut tracks = Vec::with_capacity(count as usize);
            let mut prop_buf = [0u8; 64];

            for i in 0..count {
                let track_type = Self::get_track_prop_string_raw(
                    &self.api, handle, i, "type", &mut prop_buf,
                );
                let id = Self::get_track_prop_int_raw(
                    &self.api, handle, i, "id", &mut prop_buf,
                )
                .unwrap_or(i + 1);

                let title = Self::resolve_track_title_raw(
                    &self.api, handle, i, &mut prop_buf,
                );
                let lang = Self::get_track_prop_string_raw(
                    &self.api, handle, i, "lang", &mut prop_buf,
                );
                let is_selected_by_list = Self::track_prop_equals_raw(
                    &self.api, handle, i, "selected", b"yes", &mut prop_buf,
                );

                let selected = match track_type.as_str() {
                    "audio" => {
                        if current_aid == "no" {
                            false
                        } else if let Ok(aid_id) = current_aid.parse::<i64>() {
                            id == aid_id
                        } else {
                            is_selected_by_list
                        }
                    }
                    "sub" => {
                        if current_sid == "no" {
                            false
                        } else if let Ok(sid_id) = current_sid.parse::<i64>() {
                            id == sid_id
                        } else {
                            is_selected_by_list
                        }
                    }
                    "video" => {
                        if current_vid == "no" {
                            false
                        } else if let Ok(vid_id) = current_vid.parse::<i64>() {
                            id == vid_id
                        } else {
                            is_selected_by_list
                        }
                    }
                    _ => is_selected_by_list,
                };

                let codec = Self::get_track_prop_string_raw(
                    &self.api, handle, i, "codec", &mut prop_buf,
                );
                let external = Self::track_prop_equals_raw(
                    &self.api, handle, i, "external", b"yes", &mut prop_buf,
                );
                let external_filename = if external {
                    Self::get_track_prop_string_raw(
                        &self.api, handle, i, "external-filename", &mut prop_buf,
                    )
                } else {
                    String::new()
                };
                let ff_index = Self::get_track_prop_int_raw(
                    &self.api, handle, i, "ff-index", &mut prop_buf,
                )
                .unwrap_or(-1);

                tracks.push(crate::commands::TrackInfo {
                    id,
                    track_type,
                    title,
                    lang,
                    selected,
                    codec,
                    external,
                    external_filename,
                    ff_index,
                });
            }

            Ok(tracks)
        })
    }

    /// Returns `(codec, channel_count)` of the active audio track.
    ///
    /// For channel count, priority is given to `track-list/{i}/demux-channel-count`
    /// so that with `audio-channels=auto-safe` and WASAPI stereo output
    /// the real source stream channel count (e.g., `6` for 5.1) is shown
    /// rather than the downmixed `2`. When audio is disabled (`aid = "no"`),
    /// returns empty strings.
    pub fn get_active_audio_info(&self) -> (String, String) {
        self.with_handle(|handle| unsafe {
            let current_aid = Self::get_string_raw(&self.api, handle, c"aid");
            if current_aid == "no" {
                return Ok((String::new(), String::new()));
            }

            let target_aid = current_aid.trim().parse::<i64>().ok();
            let count_raw = Self::get_double_raw(&self.api, handle, c"track-list/count");
            let count = if count_raw > 0.0 {
                (count_raw as i64).min(256)
            } else {
                0
            };

            let mut track_codec = String::new();
            let mut demux_channels = String::new();
            let mut prop_buf = [0u8; 64];

            for i in 0..count {
                let track_type = Self::get_track_prop_string_raw(
                    &self.api, handle, i, "type", &mut prop_buf,
                );
                if track_type != "audio" {
                    continue;
                }

                let is_match = if let Some(aid_id) = target_aid {
                    Self::get_track_prop_int_raw(&self.api, handle, i, "id", &mut prop_buf)
                        == Some(aid_id)
                } else {
                    Self::track_prop_equals_raw(
                        &self.api, handle, i, "selected", b"yes", &mut prop_buf,
                    )
                };

                if is_match {
                    track_codec = Self::get_track_prop_string_raw(
                        &self.api, handle, i, "codec", &mut prop_buf,
                    );
                    demux_channels = Self::get_track_prop_string_raw(
                        &self.api, handle, i, "demux-channel-count", &mut prop_buf,
                    );
                    break;
                }
            }

            let prop_codec = Self::get_string_raw(&self.api, handle, c"audio-codec-name");
            let prop_channels =
                Self::get_string_raw(&self.api, handle, c"audio-params/channel-count");

            let codec = if !track_codec.trim().is_empty() {
                track_codec.trim().to_string()
            } else {
                prop_codec.trim().to_string()
            };
            let channels = resolve_audio_channel_count(&demux_channels, &prop_channels);

            Ok((codec, channels))
        })
        .unwrap_or_default()
    }

    /// Returns `(audio_language, subtitle_language)` for the currently active `aid`/`sid` tracks.
    pub fn get_active_track_languages(&self) -> (String, String) {
        self.with_handle(|handle| unsafe {
            let current_aid = Self::get_string_raw(&self.api, handle, c"aid");
            let current_sid = Self::get_string_raw(&self.api, handle, c"sid");
            let want_audio = !current_aid.trim().is_empty() && current_aid.trim() != "no";
            let want_sub = !current_sid.trim().is_empty() && current_sid.trim() != "no";
            if !want_audio && !want_sub {
                return Ok((String::new(), String::new()));
            }

            let target_aid = current_aid.trim().parse::<i64>().ok();
            let target_sid = current_sid.trim().parse::<i64>().ok();
            let count_raw = Self::get_double_raw(&self.api, handle, c"track-list/count");
            let count = if count_raw > 0.0 {
                (count_raw as i64).min(256)
            } else {
                0
            };

            let mut audio_lang = if want_audio { Some(String::new()) } else { None };
            let mut sub_lang = if want_sub { Some(String::new()) } else { None };
            let mut found_audio = !want_audio;
            let mut found_sub = !want_sub;
            let mut prop_buf = [0u8; 64];

            for i in 0..count {
                if found_audio && found_sub {
                    break;
                }
                let track_type = Self::get_track_prop_string_raw(
                    &self.api, handle, i, "type", &mut prop_buf,
                );
                if track_type == "audio" && !found_audio {
                    let is_match = if let Some(aid_id) = target_aid {
                        Self::get_track_prop_int_raw(&self.api, handle, i, "id", &mut prop_buf)
                            == Some(aid_id)
                    } else {
                        Self::track_prop_equals_raw(
                            &self.api, handle, i, "selected", b"yes", &mut prop_buf,
                        )
                    };
                    if is_match {
                        audio_lang = Some(Self::get_track_prop_string_raw(
                            &self.api, handle, i, "lang", &mut prop_buf,
                        ));
                        found_audio = true;
                    }
                } else if track_type == "sub" && !found_sub {
                    let is_match = if let Some(sid_id) = target_sid {
                        Self::get_track_prop_int_raw(&self.api, handle, i, "id", &mut prop_buf)
                            == Some(sid_id)
                    } else {
                        Self::track_prop_equals_raw(
                            &self.api, handle, i, "selected", b"yes", &mut prop_buf,
                        )
                    };
                    if is_match {
                        sub_lang = Some(Self::get_track_prop_string_raw(
                            &self.api, handle, i, "lang", &mut prop_buf,
                        ));
                        found_sub = true;
                    }
                }
            }

            Ok((
                audio_lang.unwrap_or_default(),
                sub_lang.unwrap_or_default(),
            ))
        })
        .unwrap_or_default()
    }

    /// Extracts parsed subtitle lines directly from mpv memory (sub-lines or secondary-sub-lines property).
    ///
    /// Requests an MPV_FORMAT_NODE structure from libmpv, parses the array of objects
    /// with start, end, and text fields, strips markup, and properly frees
    /// allocated C memory via mpv_free_node_contents.
    pub fn get_sub_lines(
        &self,
        property_name: &str,
    ) -> Result<Vec<crate::commands::SubtitleLineInfo>, String> {
        self.with_handle(|handle| {
            let c_prop =
                CString::new(property_name).map_err(|e| format!("Ошибка CString: {}", e))?;
            unsafe {
                let mut root_node = std::mem::zeroed::<MpvNode>();
                let err = (self.api.get_property)(
                    handle,
                    c_prop.as_ptr(),
                    MpvFormat::Node,
                    &mut root_node as *mut _ as *mut c_void,
                );
                if err < 0 {
                    return Ok(Vec::new());
                }

                let _guard = MpvNodeResultGuard {
                    api: &self.api,
                    node: &mut root_node,
                };

                let mut lines = Vec::new();
                if root_node.format == MpvFormat::NodeArray {
                    let list_ptr = root_node.u.list;
                    if !list_ptr.is_null() {
                        let list = &*list_ptr;
                        for i in 0..list.num {
                            let item_node = &*list.values.add(i as usize);
                            if item_node.format == MpvFormat::NodeMap {
                                let map_ptr = item_node.u.list;
                                if !map_ptr.is_null() {
                                    let map = &*map_ptr;
                                    if map.keys.is_null() || map.values.is_null() {
                                        continue;
                                    }
                                    let mut start = 0.0;
                                    let mut end = 0.0;
                                    let mut text = String::new();

                                    for j in 0..map.num {
                                        let key_ptr = *map.keys.add(j as usize);
                                        if key_ptr.is_null() {
                                            continue;
                                        }
                                        let key = CStr::from_ptr(key_ptr).to_string_lossy();
                                        let val_node = &*map.values.add(j as usize);

                                        match key.as_ref() {
                                            "start" => {
                                                start = match val_node.format {
                                                    MpvFormat::Double => val_node.u.double_,
                                                    MpvFormat::Int64 => val_node.u.int64 as f64,
                                                    _ => 0.0,
                                                };
                                            }
                                            "end" => {
                                                end = match val_node.format {
                                                    MpvFormat::Double => val_node.u.double_,
                                                    MpvFormat::Int64 => val_node.u.int64 as f64,
                                                    _ => 0.0,
                                                };
                                            }
                                            "text"
                                                if val_node.format == MpvFormat::String
                                                    && !val_node.u.string.is_null() =>
                                            {
                                                text = CStr::from_ptr(val_node.u.string)
                                                    .to_string_lossy()
                                                    .into_owned();
                                            }
                                            _ => {}
                                        }
                                    }

                                    let clean_text = clean_subtitle_text(&text);
                                    if !clean_text.is_empty() {
                                        lines.push(crate::commands::SubtitleLineInfo {
                                            index: lines.len() + 1,
                                            start,
                                            end,
                                            text: clean_text,
                                            raw: Some(text),
                                            ..Default::default()
                                        });
                                    }
                                }
                            }
                        }
                    }
                }

                Ok(lines)
            }
        })
    }
}

/// Determines the displayed audio channel count.
/// Priority: source demuxer channel count (`demux-channel-count`), then
/// `audio-params/channel-count` as a fallback. Values `<= 0` are ignored.
pub(crate) fn resolve_audio_channel_count(
    demux_channel_count: &str,
    param_channel_count: &str,
) -> String {
    for raw in [demux_channel_count, param_channel_count] {
        let trimmed = raw.trim();
        if let Ok(count) = trimmed.parse::<u32>() {
            if count > 0 {
                return count.to_string();
            }
        }
    }
    String::new()
}

/// Cleans subtitle text.
///
/// The single implementation lives in `crate::commands::subtitles`;
/// here is only a thin re-export alias for call-site readability
/// inside `get_sub_lines` (the two copies previously diverged).
fn clean_subtitle_text(text: &str) -> String {
    crate::commands::clean_subtitle_text(text)
}
