//! Модуль интеграции с подсистемой System Media Transport Controls (SMTC).
//!
//! Предоставляет платформенно-независимый фасад:
//! на Windows используется реализация через Souvlaki/WinRT,
//! на остальных платформах предоставляется безопасная no-op заглушка.

pub mod types;

#[cfg(windows)]
pub mod manager;

#[cfg(windows)]
pub use manager::{SmtcHandle, SmtcService};
pub use types::{SmtcPlaybackPayload, SmtcTrackPayload};

#[cfg(not(windows))]
pub mod dummy {
    use super::types::{SmtcPlaybackPayload, SmtcTrackPayload};
    use std::sync::{Arc, Mutex};
    use tauri::AppHandle;

    pub struct SmtcService;

    impl SmtcService {
        pub fn new(_raw_hwnd: isize, _app_handle: AppHandle) -> Result<Self, String> {
            Ok(Self)
        }

        pub fn update_track(&mut self, _payload: SmtcTrackPayload) -> Result<(), String> {
            Ok(())
        }

        pub fn update_playback(&mut self, _payload: SmtcPlaybackPayload) -> Result<(), String> {
            Ok(())
        }

        pub fn clear(&mut self) -> Result<(), String> {
            Ok(())
        }
    }

    #[derive(Clone, Default)]
    pub struct SmtcHandle(pub Arc<Mutex<Option<SmtcService>>>);
}

#[cfg(not(windows))]
pub use dummy::{SmtcHandle, SmtcService};
