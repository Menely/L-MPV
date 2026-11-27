//! Торрент-стриминг: magnet-ссылки и `.torrent`-файлы через встроенный клиент librqbit.
//!
//! Сессия и её HTTP API поднимаются лениво при первом торренте на `127.0.0.1` со случайным
//! портом и только на чтение (управлять клиентом извне нельзя). Из торрента выбирается
//! самый большой медиафайл и скачивается только он; mpv открывает его как HTTP-поток
//! `/torrents/<id>/stream/<file>/<имя>`. librqbit приоритизирует куски под позицию чтения
//! и отвечает на Range-запросы, поэтому перемотка работает до окончания загрузки.
//! Данные лежат в `<exe>/data/cache/torrents` и удаляются при следующем запуске сессии.

use std::collections::HashSet;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use librqbit::http_api::{HttpApi, HttpApiOptions};
use librqbit::{AddTorrent, AddTorrentOptions, Api, Session, SessionOptions};
use librqbit_dualstack_sockets::{BindOpts, TcpListener};
use tauri::Manager;
use tokio::sync::OnceCell;

use super::types::PlayerState;

/// Магнет-ссылке нужно найти пиров через DHT и скачать метаданные.
const METADATA_TIMEOUT: Duration = Duration::from_secs(120);

const MEDIA_EXTENSIONS: &[&str] = &[
    "mkv", "mp4", "m4v", "webm", "avi", "mov", "wmv", "flv", "ts", "m2ts", "mts", "3gp", "ogv",
    "mpg", "mpeg", "vob", "mp3", "flac", "m4a", "aac", "ogg", "opus", "wav", "wma", "ape", "wv",
];

struct Engine {
    session: Arc<Session>,
    port: u16,
}

static ENGINE: OnceCell<Engine> = OnceCell::const_new();

/// Ссылка или путь, которые нужно открывать как торрент, а не как файл или сайт.
pub fn is_torrent_source(input: &str) -> bool {
    let lower = input.trim().to_ascii_lowercase();
    lower.starts_with("magnet:?")
        || lower.split(['?', '#']).next().unwrap_or_default().ends_with(".torrent")
}

fn cache_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| PathBuf::from("."))
        .join("data")
        .join("cache")
        .join("torrents")
}

async fn engine() -> Result<&'static Engine, String> {
    ENGINE
        .get_or_try_init(|| async {
            let dir = cache_dir();
            let _ = tokio::fs::remove_dir_all(&dir).await;
            tokio::fs::create_dir_all(&dir)
                .await
                .map_err(|e| format!("Не удалось создать {}: {e}", dir.display()))?;
            let session = Session::new_with_opts(
                dir,
                SessionOptions { fastresume: false, persistence: None, ..Default::default() },
            )
            .await
            .map_err(|e| format!("Не удалось запустить торрент-клиент: {e:#}"))?;

            let listener = TcpListener::bind_tcp(
                SocketAddr::from((Ipv4Addr::LOCALHOST, 0)),
                BindOpts { request_dualstack: false, reuseport: false, device: None },
            )
            .map_err(|e| format!("Не удалось открыть локальный порт стриминга: {e}"))?;
            let port = listener.bind_addr().port();
            let http = HttpApi::new(
                Api::new(session.clone(), None, None),
                Some(HttpApiOptions { read_only: true, ..Default::default() }),
            );
            tauri::async_runtime::spawn(async move {
                if let Err(err) = http.make_http_api_and_run(listener, None).await {
                    crate::logging::log_error("Torrent HTTP stream", &format!("{err:#}"));
                }
            });
            Ok(Engine { session, port })
        })
        .await
}

fn add_request(source: &str) -> Result<AddTorrent<'static>, String> {
    let lower = source.to_ascii_lowercase();
    if lower.starts_with("magnet:") || lower.starts_with("http://") || lower.starts_with("https://") {
        return Ok(AddTorrent::from_url(source.to_string()));
    }
    let path = source.strip_prefix("file://").unwrap_or(source);
    AddTorrent::from_local_filename(path).map_err(|e| format!("{e:#}"))
}

/// Индекс воспроизводимого файла: самый большой медиафайл, иначе самый большой вообще.
fn pick_file(files: &[(PathBuf, u64)]) -> Option<usize> {
    let is_media = |path: &Path| {
        path.extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| MEDIA_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
    };
    let largest = |media_only: bool| {
        files
            .iter()
            .enumerate()
            .filter(|(_, (path, _))| !media_only || is_media(path))
            .max_by_key(|(_, (_, len))| *len)
            .map(|(idx, _)| idx)
    };
    largest(true).or_else(|| largest(false))
}

fn encode_segment(segment: &str) -> String {
    segment
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

async fn resolve_stream_url(source: &str) -> Result<String, String> {
    let engine = engine().await?;
    let add = add_request(source)?;
    let response = tokio::time::timeout(
        METADATA_TIMEOUT,
        engine.session.add_torrent(add, Some(AddTorrentOptions { overwrite: true, ..Default::default() })),
    )
    .await
    .map_err(|_| "Не удалось получить метаданные торрента: нет пиров".to_string())?
    .map_err(|e| format!("{e:#}"))?;
    let handle = response.into_handle().ok_or("Торрент добавлен без загрузки")?;
    // Выбор файлов librqbit принимает только после проверки уже скачанных кусков.
    handle.wait_until_initialized().await.map_err(|e| format!("{e:#}"))?;

    let files: Vec<(PathBuf, u64)> = handle
        .with_metadata(|meta| {
            meta.file_infos.iter().map(|f| (f.relative_filename.clone(), f.len)).collect()
        })
        .map_err(|e| format!("{e:#}"))?;
    let file_id = pick_file(&files).ok_or("В торренте нет файлов")?;
    engine
        .session
        .update_only_files(&handle, &HashSet::from([file_id]))
        .await
        .map_err(|e| format!("{e:#}"))?;

    let name = files[file_id]
        .0
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| format!("file-{file_id}"));
    Ok(format!(
        "http://127.0.0.1:{}/torrents/{}/stream/{file_id}/{}",
        engine.port,
        handle.id(),
        encode_segment(&name)
    ))
}

/// Открывает magnet-ссылку, URL или путь к `.torrent` как поток в плеере.
#[tauri::command]
pub async fn open_torrent(app: tauri::AppHandle, source: String) -> Result<String, String> {
    super::streaming::emit_open_status(&app, &source, "resolving", None, None);
    let result = match resolve_stream_url(source.trim()).await {
        Ok(url) => super::streaming::open_stream(&app.state::<PlayerState>(), &url, None, &app),
        Err(err) => Err(err),
    };
    if let Err(err) = &result {
        crate::logging::log_error("Torrent open", err);
        super::streaming::emit_open_status(&app, &source, "failed", None, Some(err.clone()));
        return Err(format!("TORRENT_FAILED: {err}"));
    }
    result
}

/// Для путей из командной строки, проводника и недавних: открытие без блокировки вызывающего.
pub fn spawn_open(app: &tauri::AppHandle, source: &str) {
    let (app, source) = (app.clone(), source.to_string());
    tauri::async_runtime::spawn(async move {
        let _ = open_torrent(app, source).await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_torrent_sources() {
        assert!(is_torrent_source("magnet:?xt=urn:btih:abc"));
        assert!(is_torrent_source("/home/u/Downloads/Movie.TORRENT"));
        assert!(is_torrent_source("https://example.org/a.torrent?key=1"));
        assert!(!is_torrent_source("https://youtu.be/x"));
        assert!(!is_torrent_source("/home/u/movie.mkv"));
    }

    #[test]
    fn picks_largest_media_file_over_larger_non_media() {
        let files = vec![
            (PathBuf::from("extras/sample.mkv"), 50),
            (PathBuf::from("movie.mkv"), 900),
            (PathBuf::from("disc.iso.rar"), 2000),
            (PathBuf::from("readme.txt"), 1),
        ];
        assert_eq!(pick_file(&files), Some(1));
        assert_eq!(pick_file(&[(PathBuf::from("a.bin"), 3), (PathBuf::from("b.bin"), 9)]), Some(1));
        assert_eq!(pick_file(&[]), None);
    }

    #[test]
    fn encodes_file_name_segment() {
        assert_eq!(encode_segment("Мой фильм [1080p].mkv"), "%D0%9C%D0%BE%D0%B9%20%D1%84%D0%B8%D0%BB%D1%8C%D0%BC%20%5B1080p%5D.mkv");
    }
}
