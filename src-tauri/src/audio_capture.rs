//! Модуль захвата системного звука через Windows WASAPI Loopback.
//!
//! Захватывает PCM-аудиопоток с устройства вывода по умолчанию,
//! выполняет быстрое преобразование Фурье (FFT 1024) на 32 студийные
//! полосы частот (глубокий суб-бас, панч, голос, верхняя середина, воздух)
//! с логарифмической шкалой децибел (dBFS) и отдаёт спектр в UI.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use windows::Win32::Media::Audio::{
    eConsole, eMultimedia, eRender, IAudioCaptureClient, IAudioClient,
    IMMDeviceEnumerator, MMDeviceEnumerator,
    AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
    CLSCTX_ALL, COINIT_MULTITHREADED,
};

/// Размер блока FFT (1024 отсчёта = ~46.8 Гц разрешение на бин при 48 кГц).
const FFT_SIZE: usize = 1024;
/// Количество логарифмических полос спектра (третьоктавный студийный эквалайзер).
const BANDS_COUNT: usize = 32;
/// Максимальный поддерживаемый шаг задержки в потоке сна (80 мс).
const IDLE_SLEEP_DURATION: Duration = Duration::from_millis(80);

/// GUID подтипа KSDATAFORMAT_SUBTYPE_PCM (00000001-0000-0010-8000-00aa00389b71) в байтах LE.
const KSDATAFORMAT_SUBTYPE_PCM_BYTES: [u8; 16] = [
    0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00,
    0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
];

/// GUID подтипа KSDATAFORMAT_SUBTYPE_IEEE_FLOAT (00000003-0000-0010-8000-00aa00389b71) в байтах LE.
const KSDATAFORMAT_SUBTYPE_IEEE_FLOAT_BYTES: [u8; 16] = [
    0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00,
    0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
];

/// Формат аудиосэмплов потока WASAPI Loopback.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SampleFormat {
    Float32,
    Pcm8,
    Pcm16,
    Pcm24,
    Pcm32,
    Unsupported(u16, u16),
}

/// RAII-обёртка для автоматического освобождения памяти COM через `CoTaskMemFree`.
struct CoTaskMemGuard(*const core::ffi::c_void);

impl Drop for CoTaskMemGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                CoTaskMemFree(Some(self.0));
            }
        }
    }
}

/// Определение формата сэмплов по полям `WAVEFORMATEX` и `SubFormat` (для `WAVE_FORMAT_EXTENSIBLE`).
fn detect_sample_format(
    format_tag: u16,
    bits_per_sample: u16,
    cb_size: u16,
    subformat_guid_bytes: Option<[u8; 16]>,
) -> SampleFormat {
    match format_tag {
        3 if bits_per_sample == 32 => SampleFormat::Float32,
        1 => match bits_per_sample {
            8 => SampleFormat::Pcm8,
            16 => SampleFormat::Pcm16,
            24 => SampleFormat::Pcm24,
            32 => SampleFormat::Pcm32,
            _ => SampleFormat::Unsupported(format_tag, bits_per_sample),
        },
        0xFFFE if cb_size >= 22 => match subformat_guid_bytes {
            Some(guid) if guid == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT_BYTES && bits_per_sample == 32 => {
                SampleFormat::Float32
            }
            Some(guid) if guid == KSDATAFORMAT_SUBTYPE_PCM_BYTES => match bits_per_sample {
                8 => SampleFormat::Pcm8,
                16 => SampleFormat::Pcm16,
                24 => SampleFormat::Pcm24,
                32 => SampleFormat::Pcm32,
                _ => SampleFormat::Unsupported(format_tag, bits_per_sample),
            },
            _ => SampleFormat::Unsupported(format_tag, bits_per_sample),
        },
        _ => SampleFormat::Unsupported(format_tag, bits_per_sample),
    }
}

/// Построение логарифмических границ частотных полос (25 Гц..19 кГц) по частоте дискретизации.
fn build_band_indices(sample_rate: u32) -> [usize; BANDS_COUNT + 1] {
    let effective_rate = sample_rate.max(8_000) as f32;
    let nyquist = (effective_rate * 0.5 - 100.0).max(1_000.0);
    let min_freq = 25.0f32;
    let max_freq = 19_000.0f32.min(nyquist);
    let bin_freq = effective_rate / FFT_SIZE as f32;
    let max_bin = FFT_SIZE / 2 - 1;

    let mut band_indices = [0usize; BANDS_COUNT + 1];
    for (i, item) in band_indices.iter_mut().enumerate() {
        let norm = i as f32 / BANDS_COUNT as f32;
        let freq = min_freq * (max_freq / min_freq).powf(norm);
        let bin = (freq / bin_freq).round() as usize;
        *item = bin.clamp(1, max_bin);
    }

    // Гарантируем строгую монотонность диапазонов полос в пределах [1 ..= FFT_SIZE / 2]
    for i in 1..=BANDS_COUNT {
        if band_indices[i] <= band_indices[i - 1] {
            band_indices[i] = (band_indices[i - 1] + 1).min(FFT_SIZE / 2);
        }
    }

    band_indices
}

/// Защита от `NaN`/`Inf` и ограничение значения сэмпла в диапазон `[-1.0 .. 1.0]`.
#[inline]
fn sanitize_sample(sample: f32) -> f32 {
    if sample.is_finite() {
        sample.clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

/// Универсальное сведение многоканального кадра в нормализованный моно-отсчёт `[-1.0 .. 1.0]`.
#[inline]
fn downmix_mono_sample(channels: usize, get_ch: impl Fn(usize) -> f32) -> f32 {
    if channels == 0 {
        return 0.0;
    }
    let mono = if channels == 1 {
        sanitize_sample(get_ch(0))
    } else if channels == 2 {
        (sanitize_sample(get_ch(0)) + sanitize_sample(get_ch(1))) * 0.5
    } else if channels >= 6 {
        // 5.1 / 7.1: акцентируем Center (голос = ch 2) и LFE (сабвуфер = ch 3)
        (sanitize_sample(get_ch(0)) * 0.5
            + sanitize_sample(get_ch(1)) * 0.5
            + sanitize_sample(get_ch(2)) * 0.8
            + sanitize_sample(get_ch(3)) * 1.5)
            / 1.7
    } else {
        // 3..5 каналов (например, 3.1 или 4.0 квадро): равномерное усреднение
        let mut sum = 0.0f32;
        for ch in 0..channels {
            sum += sanitize_sample(get_ch(ch));
        }
        sum / channels as f32
    };
    mono.clamp(-1.0, 1.0)
}

/// Дедупликация повторяющихся диагностических ошибок WASAPI, чтобы не переполнять `logs/error.log`.
fn report_wasapi_error_once(last_error: &mut Option<String>, message: String) {
    if last_error.as_deref() != Some(message.as_str()) {
        crate::logging::log_error("audio-visualizer", &message);
        *last_error = Some(message);
    }
}

/// Сведение одного многоканального кадра 32-bit PCM (`i32`) в нормализованный моно-отсчёт `[-1.0 .. 1.0]`.
fn decode_pcm32_frame_mono(frame: &[i32], channels: usize) -> f32 {
    const SCALE: f32 = 2_147_483_648.0;
    let effective_channels = channels.min(frame.len());
    downmix_mono_sample(effective_channels, |idx| frame[idx] as f32 / SCALE)
}

/// Инкапсулированный процессор БПФ 1024 и 32-полосного логарифмического анализатора.
struct SpectrumProcessor {
    samples_buffer: [f32; FFT_SIZE],
    buffer_pos: usize,
    fft_input: [f32; FFT_SIZE],
    real: [f32; FFT_SIZE],
    imag: [f32; FFT_SIZE],
    smoothed_bands: [f32; BANDS_COUNT],
    bit_rev: [usize; FFT_SIZE],
    hann_window: [f32; FFT_SIZE],
    twiddles: Vec<(f32, f32)>,
}

impl SpectrumProcessor {
    /// Создание процессора с предрасчётом таблиц bit-reversal, окна Ханна и твиддл-факторов БПФ.
    fn new() -> Self {
        let mut bit_rev = [0usize; FFT_SIZE];
        let mut hann_window = [0.0f32; FFT_SIZE];
        let denom = (FFT_SIZE - 1) as f32;

        for i in 0..FFT_SIZE {
            let mut rev = 0usize;
            let mut temp = i;
            for _ in 0..10 {
                rev = (rev << 1) | (temp & 1);
                temp >>= 1;
            }
            bit_rev[i] = rev;
            hann_window[i] = 0.5 * (1.0 - (2.0 * std::f32::consts::PI * i as f32 / denom).cos());
        }

        // Предрасчёт всех 1023 комплексных множителей Radix-2 для устранения sin_cos() на каждом кадре
        let mut twiddles = Vec::with_capacity(FFT_SIZE - 1);
        let mut half = 1usize;
        while half < FFT_SIZE {
            let step = half << 1;
            let angle_step = -2.0 * std::f32::consts::PI / step as f32;
            for j in 0..half {
                let (w_im, w_re) = (angle_step * j as f32).sin_cos();
                twiddles.push((w_re, w_im));
            }
            half = step;
        }

        Self {
            samples_buffer: [0.0f32; FFT_SIZE],
            buffer_pos: 0,
            fft_input: [0.0f32; FFT_SIZE],
            real: [0.0f32; FFT_SIZE],
            imag: [0.0f32; FFT_SIZE],
            smoothed_bands: [0.0f32; BANDS_COUNT],
            bit_rev,
            hann_window,
            twiddles,
        }
    }

    /// Сброс кольцевого буфера и сглаженных полос при переходе визуализатора в сон.
    fn reset(&mut self) {
        self.samples_buffer.fill(0.0);
        self.buffer_pos = 0;
        self.smoothed_bands.fill(0.0);
    }

    /// Запись одного моно-отсчёта в кольцевой буфер.
    #[inline]
    fn push_sample(&mut self, sample: f32) {
        self.samples_buffer[self.buffer_pos] = sample;
        self.buffer_pos = (self.buffer_pos + 1) % FFT_SIZE;
    }

    /// Заполнение `frames` отсчётов тишиной (при `AUDCLNT_BUFFERFLAGS_SILENT` или неподдерживаемом формате).
    fn push_silent(&mut self, frames: u32) {
        let count = (frames as usize).min(FFT_SIZE);
        for _ in 0..count {
            self.push_sample(0.0);
        }
    }

    /// Декодирование сырого аудиопакета WASAPI в кольцевой буфер.
    unsafe fn decode_packet(
        &mut self,
        data_ptr: *mut u8,
        frames: u32,
        channels: u32,
        sample_format: SampleFormat,
    ) {
        let ch = channels as usize;
        let total = (frames * channels) as usize;
        match sample_format {
            SampleFormat::Float32 => {
                let slice = std::slice::from_raw_parts(data_ptr as *const f32, total);
                for frame in slice.chunks_exact(ch) {
                    self.push_sample(downmix_mono_sample(ch, |idx| frame[idx]));
                }
            }
            SampleFormat::Pcm8 => {
                let slice = std::slice::from_raw_parts(data_ptr as *const u8, total);
                for frame in slice.chunks_exact(ch) {
                    self.push_sample(downmix_mono_sample(ch, |idx| (frame[idx] as f32 - 128.0) / 128.0));
                }
            }
            SampleFormat::Pcm16 => {
                let slice = std::slice::from_raw_parts(data_ptr as *const i16, total);
                for frame in slice.chunks_exact(ch) {
                    self.push_sample(downmix_mono_sample(ch, |idx| frame[idx] as f32 / 32768.0));
                }
            }
            SampleFormat::Pcm24 => {
                let slice = std::slice::from_raw_parts(data_ptr as *const u8, total * 3);
                for frame in slice.chunks_exact(ch * 3) {
                    self.push_sample(downmix_mono_sample(ch, |idx| {
                        let off = idx * 3;
                        let raw = (frame[off] as i32)
                            | ((frame[off + 1] as i32) << 8)
                            | (((frame[off + 2] as i8) as i32) << 16);
                        raw as f32 / 8388608.0
                    }));
                }
            }
            SampleFormat::Pcm32 => {
                let slice = std::slice::from_raw_parts(data_ptr as *const i32, total);
                for frame in slice.chunks_exact(ch) {
                    self.push_sample(decode_pcm32_frame_mono(frame, ch));
                }
            }
            SampleFormat::Unsupported(_, _) => self.push_silent(frames),
        }
    }

    /// Вычисление 1024-точечного БПФ и обновление 32 сглаженных полос спектра.
    fn compute_bands(&mut self, band_indices: &[usize; BANDS_COUNT + 1]) -> [f32; BANDS_COUNT] {
        for i in 0..FFT_SIZE {
            self.fft_input[i] = self.samples_buffer[(self.buffer_pos + i) % FFT_SIZE];
            let rev = self.bit_rev[i];
            self.real[rev] = self.fft_input[i] * self.hann_window[i];
            self.imag[rev] = 0.0;
        }

        let mut half = 1usize;
        while half < FFT_SIZE {
            let step = half << 1;
            let twiddle_offset = half - 1;
            for j in 0..half {
                let (w_re, w_im) = self.twiddles[twiddle_offset + j];
                let mut group = 0;
                while group < FFT_SIZE {
                    let idx1 = group + j;
                    let idx2 = idx1 + half;
                    let v_re = self.real[idx2] * w_re - self.imag[idx2] * w_im;
                    let v_im = self.real[idx2] * w_im + self.imag[idx2] * w_re;
                    self.real[idx2] = self.real[idx1] - v_re;
                    self.imag[idx2] = self.imag[idx1] - v_im;
                    self.real[idx1] += v_re;
                    self.imag[idx1] += v_im;
                    group += step;
                }
            }
            half = step;
        }

        for b in 0..BANDS_COUNT {
            let start_bin = band_indices[b];
            let end_bin = band_indices[b + 1];
            let count = (end_bin - start_bin).max(1) as f32;

            let mut max_mag = 0.0f32;
            let mut sum_sq = 0.0f32;
            for k in start_bin..end_bin {
                let mag_sq = self.real[k] * self.real[k] + self.imag[k] * self.imag[k];
                let mag = mag_sq.sqrt();
                if mag > max_mag {
                    max_mag = mag;
                }
                sum_sq += mag_sq;
            }

            let rms_mag = (sum_sq / count).sqrt();
            let combined_mag = max_mag * 0.7 + rms_mag * 0.3;
            let norm_mag = (combined_mag * 4.0 / FFT_SIZE as f32).max(1e-5);
            let db = 20.0 * norm_mag.log10();
            let adjusted_db = db + (b as f32) * 0.75;
            let normalized = ((adjusted_db + 46.0) / 46.0).clamp(0.0, 1.0);

            if normalized > self.smoothed_bands[b] {
                self.smoothed_bands[b] = self.smoothed_bands[b] * 0.15 + normalized * 0.85;
            } else {
                self.smoothed_bands[b] *= 0.82;
            }
        }

        self.smoothed_bands
    }
}

/// Потокобезопасный контроллер захвата звука и вычисления спектра.
pub struct AudioCaptureManager {
    /// Флаг работы фонового потока (false — завершение потока).
    is_running: Arc<AtomicBool>,
    /// Флаг активности захвата (true — захват работает, false — спит).
    is_active: Arc<AtomicBool>,
    /// Буфер последних вычисленных 32 полос спектра [0.0 .. 1.0].
    spectrum: Arc<Mutex<[f32; BANDS_COUNT]>>,
    /// Дескриптор фонового потока для мгновенного пробуждения и корректного join при выходе.
    thread_handle: Option<thread::JoinHandle<()>>,
}

impl AudioCaptureManager {
    /// Создание и запуск менеджера захвата в фоновом потоке.
    pub fn new() -> Self {
        let is_running = Arc::new(AtomicBool::new(true));
        let is_active = Arc::new(AtomicBool::new(false));
        let spectrum = Arc::new(Mutex::new([0.0f32; BANDS_COUNT]));

        let running_clone = is_running.clone();
        let active_clone = is_active.clone();
        let spectrum_clone = spectrum.clone();

        let handle = thread::Builder::new()
            .name("l-mpv-audio-capture".to_string())
            .spawn(move || {
                run_capture_loop(running_clone, active_clone, spectrum_clone);
            })
            .expect("Не удалось запустить фоновый поток захвата звука");

        Self {
            is_running,
            is_active,
            spectrum,
            thread_handle: Some(handle),
        }
    }

    /// Установка активности захвата (включается при отображении UI визуализатора).
    pub fn set_active(&self, active: bool) {
        let was_active = self.is_active.swap(active, Ordering::SeqCst);
        if active && !was_active {
            if let Some(ref handle) = self.thread_handle {
                handle.thread().unpark();
            }
        }
    }

    /// Получение текущего среза спектра (32 нормализованных значения от 0.0 до 1.0).
    pub fn get_spectrum(&self) -> [f32; BANDS_COUNT] {
        if let Ok(guard) = self.spectrum.lock() {
            *guard
        } else {
            [0.0f32; BANDS_COUNT]
        }
    }
}

impl Drop for AudioCaptureManager {
    fn drop(&mut self) {
        self.is_running.store(false, Ordering::SeqCst);
        self.is_active.store(false, Ordering::SeqCst);
        if let Some(handle) = self.thread_handle.take() {
            handle.thread().unpark();
            let _ = handle.join();
        }
    }
}

/// Чтение всех доступных аудиопакетов WASAPI за один цикл кадра.
fn drain_wasapi_packets(
    capture_client: &IAudioCaptureClient,
    processor: &mut SpectrumProcessor,
    channels: u32,
    sample_format: SampleFormat,
    last_error: &mut Option<String>,
) -> bool {
    let mut packet_length = match unsafe { capture_client.GetNextPacketSize() } {
        Ok(len) => len,
        Err(err) => {
            report_wasapi_error_once(
                last_error,
                format!("Поток WASAPI GetNextPacketSize прерван: {}", err),
            );
            return false;
        }
    };

    if packet_length == 0 {
        thread::sleep(Duration::from_millis(6));
        return true;
    }

    while packet_length > 0 {
        let mut data_ptr = std::ptr::null_mut();
        let mut frames_available = 0u32;
        let mut flags = 0u32;

        let hr = unsafe {
            capture_client.GetBuffer(&mut data_ptr, &mut frames_available, &mut flags, None, None)
        };

        if hr.is_ok() && !data_ptr.is_null() && frames_available > 0 {
            let is_silent = (flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0;
            if is_silent {
                processor.push_silent(frames_available);
            } else {
                unsafe {
                    processor.decode_packet(data_ptr, frames_available, channels, sample_format);
                }
            }
            unsafe {
                let _ = capture_client.ReleaseBuffer(frames_available);
            }
        } else {
            if let Err(err) = hr {
                report_wasapi_error_once(
                    last_error,
                    format!("Ошибка IAudioCaptureClient::GetBuffer: {}", err),
                );
            }
            return false;
        }

        packet_length = unsafe { capture_client.GetNextPacketSize() }.unwrap_or_default();
    }

    true
}

/// Главный рабочий цикл потока WASAPI Loopback.
fn run_capture_loop(
    is_running: Arc<AtomicBool>,
    is_active: Arc<AtomicBool>,
    spectrum: Arc<Mutex<[f32; BANDS_COUNT]>>,
) {
    let co_res = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    // RPC_E_CHANGED_MODE (0x80010106) не мешает работе в потоке с уже заданной моделью COM
    if let Err(err) = co_res {
        if err.code().0 != -2147417850 {
            crate::logging::log_error(
                "audio-visualizer",
                &format!("Ошибка CoInitializeEx в потоке WASAPI: {}", err),
            );
        }
    }

    let mut processor = SpectrumProcessor::new();
    let mut last_error: Option<String> = None;
    let mut logged_console_fallback = false;

    while is_running.load(Ordering::Relaxed) {
        if !is_active.load(Ordering::Relaxed) {
            processor.reset();
            if let Ok(mut guard) = spectrum.lock() {
                if guard.iter().any(|&v| v > 0.001) {
                    *guard = [0.0f32; BANDS_COUNT];
                }
            }
            thread::park_timeout(IDLE_SLEEP_DURATION);
            continue;
        }

        let (audio_client, capture_client, channels, sample_rate, sample_format) =
            match unsafe { init_wasapi_loopback(&mut logged_console_fallback) } {
                Ok(client) => client,
                Err(err) => {
                    report_wasapi_error_once(&mut last_error, err);
                    thread::park_timeout(Duration::from_millis(300));
                    continue;
                }
            };

        if let SampleFormat::Unsupported(tag, bits) = sample_format {
            report_wasapi_error_once(
                &mut last_error,
                format!(
                    "Неподдерживаемый аудиоформат WASAPI Loopback: format_tag=0x{:04X}, bits={}, channels={}, rate={} Гц",
                    tag, bits, channels, sample_rate
                ),
            );
        }

        if let Err(err) = unsafe { audio_client.Start() } {
            report_wasapi_error_once(
                &mut last_error,
                format!("Ошибка запуска IAudioClient::Start: {}", err),
            );
            thread::park_timeout(Duration::from_millis(200));
            continue;
        }

        if !matches!(sample_format, SampleFormat::Unsupported(_, _)) && last_error.take().is_some() {
            crate::logging::log_info(
                "audio-visualizer",
                &format!(
                    "WASAPI Loopback восстановлен ({} Гц, {} кан., формат {:?})",
                    sample_rate, channels, sample_format
                ),
            );
        }

        let band_indices = build_band_indices(sample_rate);
        while is_running.load(Ordering::Relaxed) && is_active.load(Ordering::Relaxed) {
            if !drain_wasapi_packets(
                &capture_client,
                &mut processor,
                channels,
                sample_format,
                &mut last_error,
            ) {
                break;
            }
            let bands = processor.compute_bands(&band_indices);
            if let Ok(mut guard) = spectrum.lock() {
                *guard = bands;
            }
            thread::sleep(Duration::from_millis(20));
        }

        let _ = unsafe { audio_client.Stop() };
    }

    unsafe {
        CoUninitialize();
    }
}

/// Инициализация интерфейса WASAPI Loopback Capture на устройстве по умолчанию.
unsafe fn init_wasapi_loopback(
    logged_console_fallback: &mut bool,
) -> Result<(IAudioClient, IAudioCaptureClient, u32, u32, SampleFormat), String> {
    let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
        .map_err(|e| format!("Ошибка создания MMDeviceEnumerator: {}", e))?;

    let device = match enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia) {
        Ok(dev) => {
            *logged_console_fallback = false;
            dev
        }
        Err(err_mm) => match enumerator.GetDefaultAudioEndpoint(eRender, eConsole) {
            Ok(dev) => {
                if !*logged_console_fallback {
                    *logged_console_fallback = true;
                    crate::logging::log_warn(
                        "audio-visualizer",
                        &format!(
                            "Не найдено устройство eMultimedia ({}), использован fallback eConsole",
                            err_mm
                        ),
                    );
                }
                dev
            }
            Err(err_console) => {
                return Err(format!(
                    "Ошибка получения аудиоустройства по умолчанию (eMultimedia: {}; eConsole: {})",
                    err_mm, err_console
                ));
            }
        },
    };

    let audio_client: IAudioClient = device
        .Activate(CLSCTX_ALL, None)
        .map_err(|e| format!("Ошибка активации IAudioClient: {}", e))?;

    let mix_format_ptr = audio_client
        .GetMixFormat()
        .map_err(|e| format!("Ошибка получения MixFormat: {}", e))?;
    let _mix_format_guard = CoTaskMemGuard(mix_format_ptr as *const core::ffi::c_void);

    let wave_format = &*mix_format_ptr;
    let channels = (wave_format.nChannels as u32).max(1);
    let sample_rate = wave_format.nSamplesPerSec.max(8_000);
    let format_tag = wave_format.wFormatTag;
    let bits_per_sample = wave_format.wBitsPerSample;
    let cb_size = wave_format.cbSize;

    // В WAVEFORMATEXTENSIBLE за 18-байтным заголовком WAVEFORMATEX идут:
    // Samples (2 байта) + dwChannelMask (4 байта) + SubFormat GUID (16 байт), смещение SubFormat = 24 байта.
    let subformat_guid_bytes = if format_tag == 0xFFFE && cb_size >= 22 {
        let base_ptr = mix_format_ptr as *const u8;
        let guid_slice = std::slice::from_raw_parts(base_ptr.add(24), 16);
        let mut guid = [0u8; 16];
        guid.copy_from_slice(guid_slice);
        Some(guid)
    } else {
        None
    };

    let sample_format = detect_sample_format(
        format_tag,
        bits_per_sample,
        cb_size,
        subformat_guid_bytes,
    );

    let hns_buffer_duration = 200_000i64; // 20ms буфер
    let init_result = audio_client.Initialize(
        AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK,
        hns_buffer_duration,
        0,
        mix_format_ptr,
        None,
    );

    if let Err(err_20ms) = init_result {
        // Некоторые аудиодрайверы отклоняют фиксированные 20ms: повторяем с длительностью по умолчанию (0)
        audio_client
            .Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK,
                0,
                0,
                mix_format_ptr,
                None,
            )
            .map_err(|err_auto| {
                format!(
                    "Ошибка инициализации loopback audio client (20ms: {}; auto: {})",
                    err_20ms, err_auto
                )
            })?;
    }

    let capture_client: IAudioCaptureClient = audio_client
        .GetService()
        .map_err(|e| format!("Ошибка получения IAudioCaptureClient: {}", e))?;

    Ok((audio_client, capture_client, channels, sample_rate, sample_format))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn тест_различения_32_битного_pcm_и_ieee_float_в_wave_format_extensible() {
        assert_eq!(
            detect_sample_format(
                0xFFFE,
                32,
                22,
                Some(KSDATAFORMAT_SUBTYPE_IEEE_FLOAT_BYTES)
            ),
            SampleFormat::Float32
        );
        assert_eq!(
            detect_sample_format(
                0xFFFE,
                32,
                22,
                Some(KSDATAFORMAT_SUBTYPE_PCM_BYTES)
            ),
            SampleFormat::Pcm32
        );
        assert_eq!(
            detect_sample_format(
                0xFFFE,
                24,
                22,
                Some(KSDATAFORMAT_SUBTYPE_PCM_BYTES)
            ),
            SampleFormat::Pcm24
        );
        assert_eq!(
            detect_sample_format(
                0xFFFE,
                16,
                22,
                Some(KSDATAFORMAT_SUBTYPE_PCM_BYTES)
            ),
            SampleFormat::Pcm16
        );
        assert_eq!(
            detect_sample_format(1, 8, 0, None),
            SampleFormat::Pcm8
        );
        // Без валидного SubFormat 32-bit extensible не должен слепо считаться Float32
        assert_eq!(
            detect_sample_format(0xFFFE, 32, 0, None),
            SampleFormat::Unsupported(0xFFFE, 32)
        );
    }

    #[test]
    fn тест_декодирования_32_битного_pcm_и_защиты_от_nan() {
        let half_pos = i32::MAX / 2;
        let mono = decode_pcm32_frame_mono(&[half_pos, half_pos], 2);
        assert!((mono - 0.5).abs() < 0.001, "mono={mono}");

        let quad = downmix_mono_sample(4, |idx| [0.2, 0.4, 0.6, 0.8][idx]);
        assert!((quad - 0.5).abs() < 0.001, "quad={quad}");

        let nan_guarded = downmix_mono_sample(2, |idx| [f32::NAN, f32::INFINITY][idx]);
        assert_eq!(nan_guarded, 0.0);
    }

    #[test]
    fn тест_пересчёта_полос_спектра_для_разных_частот_дискретизации() {
        let bands_44k = build_band_indices(44_100);
        let bands_48k = build_band_indices(48_000);
        let bands_96k = build_band_indices(96_000);

        for bands in [&bands_44k, &bands_48k, &bands_96k] {
            for i in 1..=BANDS_COUNT {
                assert!(
                    bands[i] > bands[i - 1],
                    "Нарушена строгая монотонность полос на индексе {i}: {bands:?}"
                );
                assert!(bands[i] <= FFT_SIZE / 2);
            }
        }
        assert!(bands_96k[BANDS_COUNT] < bands_48k[BANDS_COUNT]);
        assert!(bands_48k[BANDS_COUNT] <= bands_44k[BANDS_COUNT]);
    }

    #[test]
    fn тест_процессора_бпф_и_сброса_состояния() {
        let mut proc = SpectrumProcessor::new();
        let bands_idx = build_band_indices(48_000);
        // Генерируем 1024 отсчёта синусоиды 1 кГц при 48 кГц
        for i in 0..FFT_SIZE {
            let t = i as f32 / 48_000.0;
            proc.push_sample((2.0 * std::f32::consts::PI * 1000.0 * t).sin());
        }
        let bands = proc.compute_bands(&bands_idx);
        assert!(
            bands.iter().any(|&v| v > 0.2),
            "Синусоида 1 кГц должна формировать заметный отклик в спектре: {bands:?}"
        );
        proc.reset();
        let empty = proc.compute_bands(&bands_idx);
        assert!(empty.iter().all(|&v| v == 0.0));
    }
}
