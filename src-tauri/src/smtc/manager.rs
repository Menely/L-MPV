//! Менеджер взаимодействия с подсистемой Windows System Media Transport Controls (SMTC).
//!
//! Обеспечивает интеграцию плеера с системным всплывающим окном управления мультимедиа
//! и обработку аппаратных мультимедийных клавиш (Play, Pause, Next, Prev, Stop).

use super::types::{SmtcPlaybackPayload, SmtcTrackPayload};
use base64::Engine;
use souvlaki::{
    MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition,
    PlatformConfig,
};
use std::fs::File;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// Сервис управления System Media Transport Controls.
pub struct SmtcService {
    /// Внутренний контроллер Souvlaki для взаимодействия с платформенным API.
    controls: MediaControls,
    /// Путь к закэшированному локальному файлу текущей обложки.
    cached_cover_path: Option<PathBuf>,
}

impl SmtcService {
    /// Инициализирует сервис SMTC с привязкой к HWND главного окна приложения.
    ///
    /// # Параметры
    /// - `raw_hwnd`: Дескриптор окна Win32 (HWND), к которому привязывается диспетчер сообщений.
    /// - `app_handle`: Дескриптор приложения Tauri для передачи команд в плеер при событиях клавиш.
    pub fn new(raw_hwnd: isize, app_handle: AppHandle) -> Result<Self, String> {
        let config = PlatformConfig {
            dbus_name: "l_mpv",
            display_name: "L-MPV",
            hwnd: Some(raw_hwnd as *mut std::ffi::c_void),
        };

        let mut controls = MediaControls::new(config)
            .map_err(|e| format!("Ошибка создания MediaControls: {:?}", e))?;

        // Клонируем AppHandle для передачи в замыкание обработчика событий
        let app_handle_for_events = app_handle.clone();

        controls
            .attach(move |event: MediaControlEvent| {
                handle_incoming_smtc_event(&app_handle_for_events, event);
            })
            .map_err(|e| format!("Ошибка привязки обработчика событий SMTC: {:?}", e))?;

        crate::logging::log_error(
            "SMTC",
            &format!("Сервис Windows SMTC успешно инициализирован для HWND: {:#x}", raw_hwnd),
        );

        Ok(Self {
            controls,
            cached_cover_path: None,
        })
    }

    /// Обновляет отображаемые метаданные текущего трека (название, автор, альбом, обложка).
    pub fn update_track(&mut self, payload: SmtcTrackPayload) -> Result<(), String> {
        // Если передан Base64 Data URL, сохраняем его во временный файл для WinRT
        if let Some(ref data_url) = payload.cover_data_url {
            if let Some(path) = save_cover_data_url_to_cache(data_url) {
                self.cached_cover_path = Some(path);
            }
        } else if let Some(ref url) = payload.cover_url {
            self.cached_cover_path = Some(PathBuf::from(url));
        }

        let cover_uri = self.cached_cover_path.as_ref().and_then(|p| {
            if p.exists() {
                Some(format!("file:///{}", p.to_string_lossy().replace('\\', "/")))
            } else {
                None
            }
        });

        let duration = payload
            .duration_sec
            .filter(|d| *d > 0.0 && d.is_finite())
            .map(Duration::from_secs_f64);

        let metadata = MediaMetadata {
            title: Some(&payload.title),
            album: payload.album.as_deref(),
            artist: payload.artist.as_deref(),
            cover_url: cover_uri.as_deref(),
            duration,
        };

        self.controls
            .set_metadata(metadata)
            .map_err(|e| format!("Ошибка обновления метаданных SMTC: {:?}", e))?;

        Ok(())
    }

    /// Обновляет статус воспроизведения (Play/Pause и текущий прогресс).
    pub fn update_playback(&mut self, payload: SmtcPlaybackPayload) -> Result<(), String> {
        let progress = payload
            .position_sec
            .filter(|p| *p >= 0.0 && p.is_finite())
            .map(|p| MediaPosition(Duration::from_secs_f64(p)));

        let playback = if payload.is_playing {
            MediaPlayback::Playing { progress }
        } else {
            MediaPlayback::Paused { progress }
        };

        self.controls
            .set_playback(playback)
            .map_err(|e| format!("Ошибка обновления статуса воспроизведения SMTC: {:?}", e))?;

        Ok(())
    }

    /// Сбрасывает метаданные и переводит SMTC в остановленное состояние.
    pub fn clear(&mut self) -> Result<(), String> {
        self.controls
            .set_playback(MediaPlayback::Stopped)
            .map_err(|e| format!("Ошибка остановки SMTC: {:?}", e))?;

        self.cached_cover_path = None;
        Ok(())
    }
}

/// Сохраняет Base64 Data URL обложки в локальный файл для доступа WinRT API.
fn save_cover_data_url_to_cache(data_url: &str) -> Option<PathBuf> {
    let parts: Vec<&str> = data_url.splitn(2, ',').collect();
    if parts.len() != 2 {
        return None;
    }

    let base64_data = parts[1];
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(base64_data)
        .ok()?;

    let cache_dir = crate::logging::get_logs_dir();
    let cover_file_path = cache_dir.join("current_smtc_cover.jpg");

    let mut file = File::create(&cover_file_path).ok()?;
    file.write_all(&decoded).ok()?;

    Some(cover_file_path)
}

/// Обрабатывает входящее мультимедийное событие от Windows (гарнитура, клавиатура, оверлей).
fn handle_incoming_smtc_event(app_handle: &AppHandle, event: MediaControlEvent) {
    let state = app_handle.state::<crate::commands::PlayerState>();

    match event {
        MediaControlEvent::Play => {
            let _ = state.mpv.set_property_string("pause", "no");
            let _ = app_handle.emit("smtc-action", "play");
        }
        MediaControlEvent::Pause => {
            let _ = state.mpv.set_property_string("pause", "yes");
            let _ = app_handle.emit("smtc-action", "pause");
        }
        MediaControlEvent::Toggle => {
            let _ = state.mpv.command("cycle pause");
            let _ = app_handle.emit("smtc-action", "toggle");
        }
        MediaControlEvent::Next => {
            let _ = state.mpv.command("playlist-next");
            let _ = app_handle.emit("smtc-action", "next");
        }
        MediaControlEvent::Previous => {
            let _ = state.mpv.command("playlist-prev");
            let _ = app_handle.emit("smtc-action", "previous");
        }
        MediaControlEvent::Stop => {
            let _ = state.mpv.command("stop");
            let _ = app_handle.emit("smtc-action", "stop");
        }
        MediaControlEvent::SetPosition(MediaPosition(dur)) => {
            let pos_str = dur.as_secs_f64();
            let _ = state.mpv.command(&format!("seek {} absolute", pos_str));
            let _ = app_handle.emit("smtc-action", "seek");
        }
        _ => {}
    }
}

/// Потокобезопасный дескриптор экземпляра SmtcService для регистрации в Tauri State.
#[derive(Clone, Default)]
pub struct SmtcHandle(pub Arc<Mutex<Option<SmtcService>>>);
