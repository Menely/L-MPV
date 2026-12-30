//! Data structures and contract module for the timeline Activity Heatmap.
//!
//! Defines strict data types for serialization and transfer between
//! the Rust backend and React frontend:
//! - Acoustic power metrics (RMS dBFS and Peak dBFS);
//! - Video stream density metrics (bitrate in kbps and frame counts);
//! - Normalized array for fast Canvas rendering (0..255).

use serde::{Deserialize, Serialize};

/// Physical heatmap metrics depending on the selected source mode.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload")]
pub enum HeatmapMetricsData {
    /// Audio track data (acoustic relief).
    #[serde(rename = "audio")]
    Audio {
        /// Root-mean-square signal level in dBFS for each interval.
        rms_db: Vec<f32>,
        /// Maximum peak signal spike in dBFS for each interval.
        peak_db: Vec<f32>,
    },
    /// Video stream data (physical frame bitrate).
    #[serde(rename = "video_bitrate")]
    VideoBitrate {
        /// Average physical interval bitrate in kbps.
        bitrate_kbps: Vec<f32>,
        /// Number of video frames/packets falling into the interval.
        packet_counts: Vec<u32>,
    },
}

/// Backend response contract when requesting a media file's heatmap.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HeatmapDataResponse {
    /// Absolute path to the source media file.
    pub media_path: String,
    /// Analysis mode ("audio" or "video_bitrate").
    pub stream_mode: String,
    /// Index of the analyzed audio track (for multi-track files).
    pub track_idx: Option<usize>,
    /// Path to external audio track file (if an external track is used).
    pub external_track_path: Option<String>,
    /// Total stream duration in seconds.
    pub duration_sec: f64,
    /// Physical duration of a single time interval (bin) in seconds.
    pub step_duration_sec: f64,
    /// Track start offset in the container in seconds (start_time).
    pub start_time_offset: f64,
    /// Normalized array of samples (0..255) for direct Canvas 2D rendering.
    pub visual_bins: Vec<u8>,
    /// Detailed physical measurements for HUD tooltip display.
    pub metrics: HeatmapMetricsData,
    /// Session request generation ID to guard against races.
    pub generation_id: u64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_audio_metrics_serialization_and_deserialization() {
        let response = HeatmapDataResponse {
            media_path: "C:/test/sample.mkv".to_string(),
            stream_mode: "audio".to_string(),
            track_idx: Some(1),
            external_track_path: None,
            duration_sec: 7200.0,
            step_duration_sec: 14.0625,
            start_time_offset: 0.08,
            visual_bins: vec![128, 255, 64],
            metrics: HeatmapMetricsData::Audio {
                rms_db: vec![-18.5, -3.01, -30.0],
                peak_db: vec![-1.2, 0.0, -12.0],
            },
            generation_id: 42,
        };

        let json = serde_json::to_string(&response)
            .expect("Failed to serialize the audio heatmap response as JSON");

        assert!(json.contains("\"type\":\"audio\""));
        assert!(json.contains("\"rms_db\":[-18.5,-3.01,-30.0]"));
        assert!(json.contains("\"generation_id\":42"));

        let deserialized: HeatmapDataResponse = serde_json::from_str(&json)
            .expect("Failed to deserialize the audio heatmap response");
        assert_eq!(deserialized, response);
    }

    #[test]
    fn test_video_bitrate_metrics_serialization_and_deserialization() {
        let response = HeatmapDataResponse {
            media_path: "C:/test/sample.mp4".to_string(),
            stream_mode: "video_bitrate".to_string(),
            track_idx: None,
            external_track_path: None,
            duration_sec: 120.0,
            step_duration_sec: 0.234375,
            start_time_offset: 0.0,
            visual_bins: vec![200, 150, 100],
            metrics: HeatmapMetricsData::VideoBitrate {
                bitrate_kbps: vec![12500.0, 9400.0, 6200.0],
                packet_counts: vec![120, 118, 95],
            },
            generation_id: 101,
        };

        let json = serde_json::to_string(&response)
            .expect("Failed to serialize the video bitrate response as JSON");

        assert!(json.contains("\"type\":\"video_bitrate\""));
        assert!(json.contains("\"bitrate_kbps\":[12500.0,9400.0,6200.0]"));

        let deserialized: HeatmapDataResponse = serde_json::from_str(&json)
            .expect("Failed to deserialize the video bitrate response");
        assert_eq!(deserialized, response);
    }
}

