//! Acoustic analysis module for the audio track Activity Heatmap.
//!
//! Provides:
//! - Streaming audio decoding via FFmpeg into 16-bit stereo PCM (48000 Hz);
//! - Energy summing of stereo channels `sqrt((L^2 + R^2) / 2)` without phase cancellation;
//! - 4-byte stereo frame alignment across arbitrary pipe chunk boundaries;
//! - RMS dBFS and Peak dBFS calculation for each of 2048 intervals.

use super::cache::WAVEFORM_SAMPLES_COUNT;
use super::manager::HeatmapTaskManager;
use super::types::{HeatmapDataResponse, HeatmapMetricsData};
use super::build_ffmpeg_command;
use std::path::Path;
use tokio::io::AsyncReadExt;

/// Audio analysis sampling rate (48000 Hz covers the full human-audible spectrum up to 24 kHz).
pub const SAMPLE_RATE_HZ: u32 = 48000;

/// Streaming accumulator of acoustic metrics across 2048 intervals.
#[derive(Debug, Clone)]
pub struct AudioStreamAccumulator {
    pub sum_sq: Vec<f64>,
    pub peak: Vec<f32>,
    pub count: Vec<u64>,
    pub samples_per_bin: f64,
    pub current_sample_idx: u64,
    /// Buffer for stitching partial 4-byte stereo frames across pipe reads.
    pub remainder: [u8; 4],
    /// Current number of buffered remainder bytes (0..3).
    pub remainder_len: usize,
}

impl AudioStreamAccumulator {
    /// Initializes the accumulator from track duration and sample rate.
    pub fn new(duration_sec: f64, sample_rate: u32, bins_count: usize) -> Self {
        let safe_duration = if duration_sec.is_finite() && duration_sec > 0.05 {
            duration_sec
        } else {
            1.0
        };
        let total_samples = (safe_duration * sample_rate as f64).max(bins_count as f64);
        let samples_per_bin = (total_samples / bins_count as f64).max(1.0);

        Self {
            sum_sq: vec![0.0; bins_count],
            peak: vec![0.0; bins_count],
            count: vec![0; bins_count],
            samples_per_bin,
            current_sample_idx: 0,
            remainder: [0u8; 4],
            remainder_len: 0,
        }
    }

    /// Registers a single complete 4-byte stereo frame (16-bit LE) internally.
    #[inline]
    fn push_stereo_frame(&mut self, frame: [u8; 4]) {
        let bins_count = self.sum_sq.len();
        let left = i16::from_le_bytes([frame[0], frame[1]]) as f32 / 32768.0;
        let right = i16::from_le_bytes([frame[2], frame[3]]) as f32 / 32768.0;

        // Energy amplitude preventing anti-phase cancellation
        let energy_amp = ((left * left + right * right) * 0.5).sqrt();

        let bin_idx = ((self.current_sample_idx as f64 / self.samples_per_bin) as usize)
            .min(bins_count.saturating_sub(1));

        self.sum_sq[bin_idx] += (energy_amp as f64) * (energy_amp as f64);
        if energy_amp > self.peak[bin_idx] {
            self.peak[bin_idx] = energy_amp;
        }
        self.count[bin_idx] += 1;
        self.current_sample_idx += 1;
    }

    /// Processes a chunk of 16-bit stereo PCM samples while preserving 4-byte frame alignment.
    /// Channel mixing uses energy summation: sqrt((L^2 + R^2) / 2).
    pub fn process_interleaved_s16_chunk(&mut self, mut chunk: &[u8]) {
        if chunk.is_empty() {
            return;
        }

        // If a partial frame (1..3 bytes) remained from the previous read, complete it
        if self.remainder_len > 0 {
            let needed = 4 - self.remainder_len;
            if chunk.len() < needed {
                self.remainder[self.remainder_len..self.remainder_len + chunk.len()]
                    .copy_from_slice(chunk);
                self.remainder_len += chunk.len();
                return;
            }

            self.remainder[self.remainder_len..4].copy_from_slice(&chunk[..needed]);
            let completed_frame = self.remainder;
            self.remainder_len = 0;
            self.push_stereo_frame(completed_frame);
            chunk = &chunk[needed..];
        }

        // Process aligned 4-byte stereo frames
        let (frames, rem) = chunk.as_chunks::<4>();
        for &frame in frames {
            self.push_stereo_frame(frame);
        }

        // Save trailing remainder (1..3 bytes) to stitch with the next read chunk
        if !rem.is_empty() {
            self.remainder[..rem.len()].copy_from_slice(rem);
            self.remainder_len = rem.len();
        }
    }

    /// Finalizes computations into normalized visual bytes (0..255) and decibels (RMS/Peak dBFS).
    pub fn finalize(self) -> (Vec<u8>, Vec<f32>, Vec<f32>) {
        let bins_count = self.sum_sq.len();
        let mut visual_bins = Vec::with_capacity(bins_count);
        let mut rms_db = Vec::with_capacity(bins_count);
        let mut peak_db = Vec::with_capacity(bins_count);

        let min_db: f32 = -60.0;

        for i in 0..bins_count {
            let count = self.count[i];
            let raw_rms = if count > 0 {
                (self.sum_sq[i] / count as f64).sqrt() as f32
            } else {
                0.0
            };
            let raw_peak = self.peak[i];

            let r_db = if raw_rms > 0.000001 && raw_rms.is_finite() {
                (20.0 * raw_rms.log10()).clamp(min_db, 0.0)
            } else {
                min_db
            };

            let p_db = if raw_peak > 0.000001 && raw_peak.is_finite() {
                (20.0 * raw_peak.log10()).clamp(min_db, 0.0)
            } else {
                min_db
            };

            // Linear-gamma mapping of -60 dBFS..0 dBFS range onto 0..255 scale
            let norm = ((r_db - min_db) / (-min_db)).clamp(0.0, 1.0);
            let visual_byte = (norm.powf(0.8) * 255.0).round() as u8;

            visual_bins.push(visual_byte);
            rms_db.push(r_db);
            peak_db.push(p_db);
        }

        (visual_bins, rms_db, peak_db)
    }
}

/// Streaming extraction of a media file's audio map via FFmpeg.
pub async fn stream_audio_heatmap(
    media_path: &Path,
    ffmpeg_bin: &Path,
    track_idx: Option<usize>,
    external_track_path: Option<&str>,
    duration_sec: f64,
    generation_id: u64,
    task_manager: &HeatmapTaskManager,
) -> Result<HeatmapDataResponse, String> {
    let mut cmd = build_ffmpeg_command(ffmpeg_bin);

    cmd.arg("-threads")
        .arg("2");

    let audio_map = match track_idx {
        Some(idx) => format!("0:a:{}", idx),
        None => "0:a:0".to_string(),
    };

    if let Some(ext_path) = external_track_path {
        cmd.arg("-i").arg(ext_path).arg("-map").arg(audio_map);
    } else {
        cmd.arg("-i").arg(media_path).arg("-map").arg(audio_map);
    }

    cmd.arg("-vn")
        .arg("-sn")
        .arg("-dn")
        .arg("-f")
        .arg("s16le")
        .arg("-ac")
        .arg("2")
        .arg("-ar")
        .arg(SAMPLE_RATE_HZ.to_string())
        .arg("-");

    task_manager.wait_for_read(generation_id).await?;
    let mut child = cmd.spawn().map_err(|e| {
        format!("Не удалось запустить процесс FFmpeg аудиоанализа: {}", e)
    })?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Не удалось перехватить stdout процесса аудиоанализа".to_string())?;

    if !task_manager.set_active_child(child, generation_id).await {
        return Err("TaskCancelled".to_string());
    }

    let mut accumulator =
        AudioStreamAccumulator::new(duration_sec, SAMPLE_RATE_HZ, WAVEFORM_SAMPLES_COUNT);
    let mut reader = stdout;
    let mut buffer = vec![0u8; 65536];

    loop {
        task_manager.wait_for_read(generation_id).await?;
        let bytes_read = match reader.read(&mut buffer).await {
            Ok(n) => n,
            Err(e) => {
                task_manager.clear_active_child(generation_id).await;
                if !task_manager.is_generation_current(generation_id) {
                    return Err("TaskCancelled".to_string());
                }
                return Err(format!("Ошибка чтения аудиопотока FFmpeg: {}", e));
            }
        };

        if bytes_read == 0 {
            break;
        }
        if !task_manager.is_generation_current(generation_id) {
            task_manager.clear_active_child(generation_id).await;
            return Err("TaskCancelled".to_string());
        }
        accumulator.process_interleaved_s16_chunk(&buffer[..bytes_read]);
    }

    // Verify successful FFmpeg exit code (guards against poisoning cache with truncated output)
    task_manager.finish_active_child(generation_id).await?;

    if accumulator.current_sample_idx == 0 {
        return Err("Аудиопоток не содержит декодируемых сэмплов".to_string());
    }

    let (visual_bins, rms_db, peak_db) = accumulator.finalize();
    let safe_duration = if duration_sec > 0.05 { duration_sec } else { 1.0 };
    let step_duration_sec = safe_duration / (WAVEFORM_SAMPLES_COUNT as f64);

    Ok(HeatmapDataResponse {
        media_path: media_path.to_string_lossy().to_string(),
        stream_mode: "audio".to_string(),
        track_idx,
        external_track_path: external_track_path.map(|s| s.to_string()),
        duration_sec: safe_duration,
        step_duration_sec,
        start_time_offset: 0.0,
        visual_bins,
        metrics: HeatmapMetricsData::Audio { rms_db, peak_db },
        generation_id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_audio_acoustic_metrics_sine() {
        let sample_rate = 48000;
        let total_samples = sample_rate;
        let mut accumulator = AudioStreamAccumulator::new(1.0, sample_rate, 512);

        let mut pcm_bytes = Vec::with_capacity(total_samples as usize * 4);
        for i in 0..total_samples {
            let t = i as f32 / sample_rate as f32;
            let val = (2.0 * std::f32::consts::PI * 1000.0 * t).sin();
            let sample_i16 = (val * 32767.0).round() as i16;
            let bytes = sample_i16.to_le_bytes();
            pcm_bytes.extend_from_slice(&bytes);
            pcm_bytes.extend_from_slice(&bytes);
        }

        accumulator.process_interleaved_s16_chunk(&pcm_bytes);
        let (_visual_bins, rms_db, peak_db) = accumulator.finalize();

        let peak0 = peak_db[10];
        let rms0 = rms_db[10];

        assert!(
            (peak0 - 0.0).abs() < 0.15,
            "Пик синуса должен быть около 0.0 dBFS, получено: {}",
            peak0
        );
        assert!(
            (rms0 - (-3.01)).abs() < 0.2,
            "RMS синуса должен быть около -3.01 dBFS, получено: {}",
            rms0
        );
    }

    #[test]
    fn test_audio_acoustic_metrics_silence() {
        let sample_rate = 48000;
        let mut accumulator = AudioStreamAccumulator::new(1.0, sample_rate, 512);
        let silence_bytes = vec![0u8; 48000 * 4];
        accumulator.process_interleaved_s16_chunk(&silence_bytes);

        let (visual_bins, rms_db, peak_db) = accumulator.finalize();
        for i in 0..512 {
            assert_eq!(visual_bins[i], 0);
            assert_eq!(rms_db[i], -60.0);
            assert_eq!(peak_db[i], -60.0);
        }
    }

    #[test]
    fn test_audio_acoustic_metrics_opposite_phase() {
        let sample_rate = 48000;
        let mut accumulator = AudioStreamAccumulator::new(1.0, sample_rate, 512);

        let left_bytes = 32767i16.to_le_bytes();
        let right_bytes = (-32767i16).to_le_bytes();
        let mut chunk = Vec::with_capacity(400);
        for _ in 0..100 {
            chunk.extend_from_slice(&left_bytes);
            chunk.extend_from_slice(&right_bytes);
        }

        accumulator.process_interleaved_s16_chunk(&chunk);
        let (_visual_bins, _rms_db, peak_db) = accumulator.finalize();

        let peak0 = peak_db[0];
        assert!(
            (peak0 - 0.0).abs() < 0.1,
            "Противофазный сигнал не должен гаситься, пик: {}",
            peak0
        );
    }

    #[test]
    fn test_audio_pcm_unaligned_chunk_boundaries() {
        let sample_rate = 48000;
        let total_samples = 4800;
        let mut pcm_bytes = Vec::with_capacity(total_samples as usize * 4);
        for i in 0..total_samples {
            let t = i as f32 / sample_rate as f32;
            let val = (2.0 * std::f32::consts::PI * 440.0 * t).sin();
            let sample_i16 = (val * 28000.0).round() as i16;
            let bytes = sample_i16.to_le_bytes();
            pcm_bytes.extend_from_slice(&bytes);
            pcm_bytes.extend_from_slice(&bytes);
        }

        let mut acc_whole = AudioStreamAccumulator::new(0.1, sample_rate, 64);
        acc_whole.process_interleaved_s16_chunk(&pcm_bytes);
        let (bins_whole, rms_whole, peak_whole) = acc_whole.finalize();

        let mut acc_split = AudioStreamAccumulator::new(0.1, sample_rate, 64);
        let sizes = [1usize, 3, 5, 7, 13, 2, 11, 19];
        let mut offset = 0;
        let mut step = 0;
        while offset < pcm_bytes.len() {
            let sz = sizes[step % sizes.len()].min(pcm_bytes.len() - offset);
            acc_split.process_interleaved_s16_chunk(&pcm_bytes[offset..offset + sz]);
            offset += sz;
            step += 1;
        }
        assert_eq!(acc_split.remainder_len, 0);
        assert_eq!(acc_split.current_sample_idx, total_samples as u64);
        let (bins_split, rms_split, peak_split) = acc_split.finalize();

        assert_eq!(bins_whole, bins_split);
        assert_eq!(rms_whole, rms_split);
        assert_eq!(peak_whole, peak_split);
    }
}

