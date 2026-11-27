//! IPC-команды управления воспроизведением, таймлайном, громкостью, зумом и телеметрией.
//!
//! Включает базовые операции mpv: play/pause/seek, а также
//! команды получения метаданных медиафайла и навигации по главам.

use super::dir_scan::{
    current_open_generation, next_open_generation,
};
use super::history::{
    save_current_playback_position,
    save_history_to_disk,
};
use super::playlist::populate_folder_playlist;
use super::tracks::load_external_tracks_internal;
use super::types::{
    escape_mpv_path, AppSettings, ChapterInfo,
    MediaInfo, PlaybackState, PlayerState,
};
use tauri::State;

fn invalidate_ambient_result<T>(
    state: &PlayerState,
    result: Result<T, String>,
) -> Result<T, String> {
    if result.is_ok() {
        state.ambient_controller.invalidate();
    }
    result
}

// ─── Открытие файла ─────────────────────────────────────

/// Открытие медиафайла для воспроизведения.
#[tauri::command]
pub fn open_file(
    app: tauri::AppHandle,
    state: State<'_, PlayerState>,
    path: String,
) -> Result<(), String> {
    open_file_internal(&state, &path, Some(&app))
}

/// Внутренняя функция открытия файла с опциональной отправкой события обновления плейлиста.
///
/// Сохранение истории и resume выполняются до `loadfile`, чтение настроек —
/// после его постановки в очередь mpv. Сканирование внешних дорожек и
/// достройка плейлиста вынесены в поток с допуском по состоянию воспроизведения.
pub fn open_file_internal(
    state: &PlayerState,
    path: &str,
    app: Option<&tauri::AppHandle>,
) -> Result<(), String> {
    open_file_internal_with_resume(state, path, None, app)
}

/// Открытие файла после перезапуска в процессе автообновления с восстановлением точной позиции и статуса паузы.
pub fn open_file_after_update_resume(
    state: &PlayerState,
    path: &str,
    position: f64,
    paused: bool,
    app: Option<&tauri::AppHandle>,
) -> Result<(), String> {
    if paused {
        let _ = state.mpv.set_property_string("pause", "yes");
    }
    open_file_internal_with_resume(
        state,
        path,
        Some(position.max(0.0)),
        app,
    )
}

fn open_file_internal_with_resume(
    state: &PlayerState,
    path: &str,
    explicit_start: Option<f64>,
    app: Option<&tauri::AppHandle>,
) -> Result<(), String> {
    // Торренты (magnet, .torrent): метаданные получаются асинхронно, вызывающий не ждёт.
    if super::torrent::is_torrent_source(path) {
        super::torrent::spawn_open(app.ok_or("STREAM_NO_APP")?, path);
        return Ok(());
    }
    // Ссылки (CLI, недавние, история): без сканирования каталога и внешних дорожек.
    if super::streaming::is_remote_source(path) {
        let app = app.ok_or("STREAM_NO_APP")?;
        return super::streaming::open_stream(state, path, None, app).map(|_| ());
    }
    super::startup::cancel_startup_for_other_file(state, path)?;
    // Сохранение позиции предыдущего файла перед открытием нового
    if !state.mpv.get_property_string("path").unwrap_or_default().is_empty() {
        save_current_playback_position(state);
        save_history_to_disk();
    }

    let transition = super::dir_scan::lock_open_transition()?;

    let target_path = std::path::PathBuf::from(path);
    let safe_target = escape_mpv_path(path);
    // Единственная точка resume: выставляем `start` ДО loadfile,
    // фронтенд второго seek не делает.
    let _ = super::history::apply_resume_start_exact(state, path, explicit_start);

    // Путь, игравший до loadfile: нужен фоновой задаче, чтобы отличить
    // «новый файл ещё грузится» от «пользователь уже переключил дальше».
    let prev_path = state
        .mpv
        .get_property_string("path")
        .unwrap_or_default();

    // Отключаем встроенный автопоиск дорожек mpv: внешние файлы подключаются строго
    // через L-MPV согласно пользовательской настройке auto_load_tracks.
    let _ = state.mpv.set_property_string("sub-auto", "no");
    let _ = state.mpv.set_property_string("audio-file-auto", "no");

    let generation = next_open_generation();
    let open_work = super::background_io::OpenWork::begin(generation, true);

    // 1. Очищаем хвост предыдущего плейлиста и ставим открытие выбранного файла в очередь mpv.
    let _ = state.mpv.command("playlist-clear");
    state.mpv.command(&format!(
        "loadfile \"{}\" replace",
        safe_target
    ))?;
    let _ = state.mpv.set_property_double("video-zoom", 0.0);
    let _ = state.mpv.set_property_double("video-pan-x", 0.0);
    let _ = state.mpv.set_property_double("video-pan-y", 0.0);
    state.ambient_controller.invalidate();
    drop(transition);

    // Read settings after queuing playback, so a slow portable disk does not
    // delay loadfile. The short-lived guard already excludes competing analysis.
    let settings = AppSettings::load_portable();
    let auto_load_tracks = settings.auto_load_tracks;
    let auto_select_external_audio = settings.auto_select_external_audio;
    if !auto_load_tracks || !auto_select_external_audio { open_work.audio_selected(); }

    // 2. Всё тяжёлое — в фон: внешние дорожки и плейлист.
    // Новое поколение отменяет устаревшую задачу прошлого открытия.
    let bg_mpv = state.mpv.clone();
    let bg_app = app.cloned();
    let bg_prev_path = prev_path.clone();
    let _ = std::thread::Builder::new()
        .name("lmpv-open-bg".to_string())
        .spawn(move || {
            let open_work = open_work;
            if current_open_generation() != generation {
                return;
            }
            // Подгружаем внешние дорожки и субтитры (если опция активна).
            // Скан каталога берётся из mtime-кэша.
            if auto_load_tracks {
                if !super::background_io::wait_for_open(
                    &bg_mpv, &target_path.to_string_lossy(), &bg_prev_path, generation, false,
                ) { return; }
                let _ = load_external_tracks_internal(
                    &bg_mpv,
                    &target_path,
                    auto_select_external_audio,
                    Some(generation),
                    &bg_prev_path,
                );
            }
            open_work.audio_selected();
            if current_open_generation() != generation {
                return;
            }
            // Фоново формируем плейлист из остальных файлов в той же папке.
            // Каталог читается один раз общим листингом (см. dir_scan).
            if !super::background_io::wait_for_open(
                &bg_mpv, &target_path.to_string_lossy(), &bg_prev_path, generation, false,
            ) { return; }
            let _ = populate_folder_playlist(
                &bg_mpv,
                &target_path,
                bg_app.as_ref(),
                generation,
                true,
            );
        });

    // 3. Переоценка Ambient Light под новое видео (авто-отключение без
    // полос). Дедупликация внутри apply отсекает лишнее — дёшево даже
    // при частых открытиях.
    {
        let current = state.ambient_controller.get_settings();
        let _ = state.ambient_controller.apply(&current);
    }

    Ok(())
}

// ─── Пауза и перемотка ──────────────────────────────────

/// Переключение паузы.
#[tauri::command]
pub fn toggle_pause(
    state: State<'_, PlayerState>,
) -> Result<(), String> {
    super::startup::cancel_startup_playback(&state, false)?;
    // Если достигнут конец воспроизведения, перезапускаем видео с самого начала
    let dur = state
        .mpv
        .get_property_double("duration")
        .unwrap_or(0.0);
    let is_eof = dur > 0.0
        && state
            .mpv
            .get_property_bool("eof-reached")
            .unwrap_or(false);
    let is_near_end = if !is_eof {
        let pos = state
            .mpv
            .get_property_double("time-pos")
            .unwrap_or(0.0);
        dur > 0.0 && pos >= (dur - 0.3)
    } else {
        dur > 0.0
    };

    let result = if is_near_end {
        let _ = state.mpv.command("seek 0 absolute+exact");
        state.mpv.set_property_string("pause", "no")
    } else {
        state.mpv.command("cycle pause")
    };
    invalidate_ambient_result(&state, result)
}

/// Установка паузы в конкретное состояние.
#[tauri::command]
pub fn set_pause(
    state: State<'_, PlayerState>,
    paused: bool,
) -> Result<(), String> {
    super::startup::cancel_startup_playback(&state, false)?;
    let mut restart = false;
    if !paused {
        let dur = state
            .mpv
            .get_property_double("duration")
            .unwrap_or(0.0);
        let is_eof = dur > 0.0
            && state
                .mpv
                .get_property_bool("eof-reached")
                .unwrap_or(false);
        restart = if !is_eof {
            let pos = state
                .mpv
                .get_property_double("time-pos")
                .unwrap_or(0.0);
            dur > 0.0 && pos >= (dur - 0.3)
        } else {
            dur > 0.0
        };
    }
    let value = if paused { "yes" } else { "no" };
    let result = if restart {
        let _ = state
            .mpv
            .command("seek 0 absolute+exact");
        state.mpv.set_property_string("pause", value)
    } else {
        state.mpv.set_property_string("pause", value)
    };
    invalidate_ambient_result(&state, result)
}

/// Перемотка на указанное количество секунд (относительная).
#[tauri::command]
pub fn seek(
    state: State<'_, PlayerState>,
    seconds: f64,
) -> Result<(), String> {
    let result = state.mpv.command(&format!(
        "seek {} relative+exact",
        seconds
    ));
    invalidate_ambient_result(&state, result)
}

/// Перемотка к абсолютной позиции в секундах.
#[tauri::command]
pub fn seek_absolute(
    state: State<'_, PlayerState>,
    seconds: f64,
) -> Result<(), String> {
    let safe_seconds =
        if seconds.is_nan() || seconds.is_infinite() {
            0.0
        } else {
            seconds.max(0.0)
        };
    let result = state.mpv.command(&format!(
        "seek {} absolute+exact",
        safe_seconds
    ));
    invalidate_ambient_result(&state, result)
}

/// Быстрый предпросмотр кадра во время перетаскивания ползунка.
///
/// По умолчанию использует `absolute+keyframes` (прыжок к ключевым кадрам без
/// перегрузки аппаратного декодера лавиной декодирования длинных GOP), а при
/// явном запросе `exact = Some(true)` — `absolute+exact`.
#[tauri::command]
pub fn seek_preview(
    state: State<'_, PlayerState>,
    seconds: f64,
    exact: Option<bool>,
) -> Result<(), String> {
    if seconds.is_nan() || seconds.is_infinite() {
        return Ok(());
    }
    let safe_seconds = seconds.max(0.0);

    let mode = if exact.unwrap_or(false) {
        "absolute+exact"
    } else {
        "absolute+keyframes"
    };

    let result = state.mpv.command(&format!(
        "seek {} {}",
        safe_seconds, mode
    ));
    invalidate_ambient_result(&state, result)
}


/// Шаг на один кадр вперед.
#[tauri::command]
pub fn frame_step(
    state: State<'_, PlayerState>,
) -> Result<(), String> {
    super::startup::cancel_startup_playback(&state, false)?;
    let result = state.mpv.command("frame-step");
    invalidate_ambient_result(&state, result)
}

/// Шаг на один кадр назад.
#[tauri::command]
pub fn frame_back_step(
    state: State<'_, PlayerState>,
) -> Result<(), String> {
    super::startup::cancel_startup_playback(&state, false)?;
    let result = state.mpv.command("frame-back-step");
    invalidate_ambient_result(&state, result)
}

// ─── Громкость и скорость ────────────────────────────────

/// Установка громкости (0-150).
#[tauri::command]
pub fn set_volume(
    state: State<'_, PlayerState>,
    volume: f64,
) -> Result<(), String> {
    state.mpv.set_property_double("volume", volume)
}

/// Установка скорости воспроизведения.
#[tauri::command]
pub fn set_speed(
    state: State<'_, PlayerState>,
    speed: f64,
) -> Result<(), String> {
    state.mpv.set_property_double("speed", speed)
}

// ─── Вид: масштаб кадра, поворот, зум ───────────────────

/// Режим масштабирования видеокадра относительно окна.
///
/// Три режима повторяют поведение MPC-HC:
/// - `stretch` — «Растянуть до размера окна»: кадр растягивается на всё
///   окно без сохранения пропорций (`keepaspect=no`);
/// - `fit` — «Вписать в окно»: кадр вписывается целиком, лишнее место
///   занимают чёрные полосы (`keepaspect=yes`, `panscan=0`);
/// - `fill` — «Заполнить экран и обрезать кадр»: кадр масштабируется по
///   правилу большего отношения, лишнее обрезается за краями окна
///   (`keepaspect=yes`, `panscan=1`).
#[tauri::command]
pub fn set_frame_mode(
    state: State<'_, PlayerState>,
    mode: String,
) -> Result<(), String> {
    // Окно плеера принадлежит Tauri: mpv не должен запрашивать у WM
    // подгонку размера окна под пропорции видео. Ставим до смены режима,
    // иначе первая смена проходит ещё с keepaspect-window=yes.
    state
        .mpv
        .set_property_string("keepaspect-window", "no")?;

    match mode.as_str() {
        // Растянуть: пропорции игнорируются, обрезки нет.
        "stretch" => {
            state.mpv.set_property_string("keepaspect", "no")?;
            let _ = state.mpv.set_property_double("panscan", 0.0);
        }
        // Вписать: кадр целиком, лишнее место — чёрные полосы.
        "fit" => {
            state.mpv.set_property_string("keepaspect", "yes")?;
            state.mpv.set_property_double("panscan", 0.0)?;
        }
        // Заполнить и обрезать: масштаб по большему отношению, края за окном.
        "fill" => {
            state.mpv.set_property_string("keepaspect", "yes")?;
            state.mpv.set_property_double("panscan", 1.0)?;
        }
        other => {
            return Err(format!("Неизвестный режим видеокадра: {other}"));
        }
    }
    // Геометрия полос letterbox/pillarbox меняется вместе с режимом.
    state.ambient_controller.invalidate();
    Ok(())
}

/// Текущий режим масштабирования видеокадра (`stretch` / `fit` / `fill`).
#[tauri::command]
pub fn get_frame_mode(state: State<'_, PlayerState>) -> String {
    let keepaspect = state
        .mpv
        .get_property_string("keepaspect")
        .unwrap_or_default();
    let panscan = state.mpv.get_property_double("panscan").unwrap_or(0.0);

    if keepaspect == "no" {
        "stretch".to_string()
    } else if panscan > 0.999 {
        "fill".to_string()
    } else {
        "fit".to_string()
    }
}

/// Поворот видео (0, 90, 180, 270 градусов).
#[tauri::command]
pub fn set_rotation(
    state: State<'_, PlayerState>,
    degrees: i64,
) -> Result<(), String> {
    let result = state.mpv.set_property_string(
        "video-rotate",
        &degrees.to_string(),
    );
    // Превью кеширует преобразования и перечитывает их по этому сигналу.
    super::thumbnails::invalidate_transforms();
    result
}

/// Установка зума и панорамирования видео.
#[tauri::command]
pub async fn set_video_zoom_and_pan(
    state: State<'_, PlayerState>,
    zoom: f64,
    pan_x: f64,
    pan_y: f64,
) -> Result<(), String> {
    if ![zoom, pan_x, pan_y].iter().all(|value| value.is_finite()) {
        return Err("Invalid video transform".into());
    }
    let (pan_x, pan_y) = if zoom.abs() < 0.001 {
        (0.0, 0.0)
    } else {
        (pan_x, pan_y)
    };
    state.mpv.command(&format!(
        "no-osd set video-zoom {zoom}; no-osd set video-pan-x {pan_x}; no-osd set video-pan-y {pan_y}"
    ))
}

/// Получение текущего зума видео.
#[tauri::command]
pub fn get_video_zoom(
    state: State<'_, PlayerState>,
) -> Result<f64, String> {
    state.mpv.get_property_double("video-zoom")
}

// ─── Цикличность и перемешивание ────────────────────────

#[tauri::command]
pub fn set_loop_file(
    state: State<'_, PlayerState>,
    loop_file: String,
) -> Result<(), String> {
    state
        .mpv
        .set_property_string("loop-file", &loop_file)
}

#[tauri::command]
pub fn set_loop_playlist(
    state: State<'_, PlayerState>,
    loop_playlist: String,
) -> Result<(), String> {
    state
        .mpv
        .set_property_string("loop-playlist", &loop_playlist)
}

/// Единый переключатель режима повтора.
///
/// Раньше контекстное меню вызывало `set_repeat_mode`, которой в бэкенде
/// не было, и три пункта подменю «Режим повтора» молча падали в
/// `console.error`. Логика режимов всегда была продублирована на фронте
/// (`PlayerControls.handleToggleRepeat`) двумя вызовами `set_loop_file` +
/// `set_loop_playlist`, поэтому она собрана здесь в одном месте: оба
/// свойства выставляются всегда, иначе переключение «повтор файла» после
/// «повтор плейлиста» оставляло бы включённым оба режима сразу.
///
/// * `0` — без повтора
/// * `1` — повтор текущего файла
/// * `2` — повтор всего плейлиста
#[tauri::command]
pub fn set_repeat_mode(
    state: State<'_, PlayerState>,
    mode: i64,
) -> Result<(), String> {
    let (loop_file, loop_playlist) = match mode {
        0 => ("no", "no"),
        1 => ("inf", "no"),
        2 => ("no", "inf"),
        other => {
            return Err(format!("Неизвестный режим повтора: {other}"));
        }
    };
    state
        .mpv
        .set_property_string("loop-file", loop_file)?;
    state
        .mpv
        .set_property_string("loop-playlist", loop_playlist)
}

/// Чтение текущего режима повтора (`0` / `1` / `2`) из свойств mpv.
#[tauri::command]
pub fn get_repeat_mode(state: State<'_, PlayerState>) -> i64 {
    let loop_playlist = state
        .mpv
        .get_property_string("loop-playlist")
        .unwrap_or_default();
    if loop_playlist == "inf" {
        return 2;
    }
    let loop_file = state
        .mpv
        .get_property_string("loop-file")
        .unwrap_or_default();
    if loop_file == "inf" {
        1
    } else {
        0
    }
}

#[tauri::command]
pub fn toggle_shuffle(
    state: State<'_, PlayerState>,
) -> Result<(), String> {
    state.mpv.command("playlist-shuffle")
}

// ─── Навигация по главам ────────────────────────────────

/// Переход к главе по индексу с покадровой точностью времени начала главы.
#[tauri::command]
pub fn seek_chapter(
    state: State<'_, PlayerState>,
    index: i64,
) -> Result<(), String> {
    let mpv = &state.mpv;
    if let Ok(time) = mpv.get_property_double(&format!("chapter-list/{}/time", index)) {
        mpv.command(&format!("seek {} absolute+exact", time))
    } else {
        state.mpv.set_property_string("chapter", &index.to_string())
    }
}

/// Получение списка глав.
#[tauri::command]
pub fn get_chapters(
    state: State<'_, PlayerState>,
) -> Result<Vec<ChapterInfo>, String> {
    let mpv = &state.mpv;
    let count = mpv
        .get_property_double("chapter-list/count")
        .unwrap_or(0.0) as i64;
    let mut chapters = Vec::new();

    for i in 0..count {
        let title = mpv
            .get_property_string(&format!(
                "chapter-list/{}/title",
                i
            ))
            .unwrap_or_else(|_| {
                format!("Глава {}", i + 1)
            });
        let time = mpv
            .get_property_double(&format!(
                "chapter-list/{}/time",
                i
            ))
            .unwrap_or(0.0);

        chapters.push(ChapterInfo {
            index: i,
            title,
            time,
        });
    }

    Ok(chapters)
}

// ─── Телеметрия и метаданные ────────────────────────────

/// Получение текущей позиции воспроизведения.
#[tauri::command]
pub fn get_position(
    state: State<'_, PlayerState>,
) -> Result<f64, String> {
    state.mpv.get_property_double("time-pos")
}

/// Получение длительности медиафайла.
#[tauri::command]
pub fn get_duration(
    state: State<'_, PlayerState>,
) -> Result<f64, String> {
    state.mpv.get_property_double("duration")
}

/// Получение текущего номера кадра.
#[tauri::command]
pub fn get_frame_number(
    state: State<'_, PlayerState>,
) -> Result<i64, String> {
    let frame = state
        .mpv
        .get_property_double("estimated-frame-number")
        .unwrap_or(0.0);
    Ok(frame as i64)
}

/// Получение общего количества кадров.
#[tauri::command]
pub fn get_frame_count(
    state: State<'_, PlayerState>,
) -> Result<i64, String> {
    let count = state
        .mpv
        .get_property_double("estimated-frame-count")
        .unwrap_or(0.0);
    Ok(count as i64)
}

/// Получение FPS видео.
#[tauri::command]
pub fn get_fps(
    state: State<'_, PlayerState>,
) -> Result<f64, String> {
    state.mpv.get_property_double("container-fps")
}

/// Получение полной информации о текущем медиафайле.
/// Определение динамического диапазона (HDR10 / HLG / SDR) по кривой гаммы и матрице.
pub(crate) fn resolve_hdr_info(gamma: &str, colormatrix: &str) -> String {
    if gamma == "pq" || gamma == "smpte2084" {
        "HDR10".to_string()
    } else if gamma == "hlg" {
        "HLG".to_string()
    } else if gamma == "dovi" {
        "Dolby Vision".to_string()
    } else if colormatrix.contains("2020") {
        "HDR (BT.2020)".to_string()
    } else if !gamma.is_empty()
        && gamma != "bt.1886"
        && gamma != "srgb"
        && gamma != "gamma22"
    {
        gamma.to_uppercase()
    } else {
        "SDR".to_string()
    }
}

/// Определение цветового пространства по праймарис и матрице цветов.
pub(crate) fn resolve_color_space(primaries: &str, colormatrix: &str) -> String {
    if primaries.contains("2020") || colormatrix.contains("2020") {
        "BT.2020".to_string()
    } else if primaries.contains("709") || colormatrix.contains("709") {
        "BT.709".to_string()
    } else if primaries.contains("dci") || primaries.contains("display-p3") {
        "DCI-P3".to_string()
    } else if primaries.contains("601")
        || primaries.contains("170m")
        || colormatrix.contains("601")
        || colormatrix.contains("170m")
    {
        "BT.601".to_string()
    } else if !primaries.is_empty() {
        primaries.to_uppercase()
    } else if !colormatrix.is_empty() {
        colormatrix.to_uppercase()
    } else {
        "—".to_string()
    }
}

/// Глубина цвета из имени пиксельного формата (`yuv420p10le`/`p010` -> 10).
/// 0 — неизвестно, 8 — обычный 8-битный формат.
pub(crate) fn parse_pixfmt_depth(pixfmt: &str) -> u32 {
    let p = pixfmt.to_ascii_lowercase();
    if p.is_empty() {
        return 0;
    }
    // Старшие глубины первыми. Матчим именно суффиксы глубины (`p10`,
    // `010`), а не голые цифры: иначе `yuv410p` (8 бит) ложно дал бы 10.
    if p.contains("p16") || p.contains("016") {
        16
    } else if p.contains("p14") || p.contains("014") {
        14
    } else if p.contains("p12") || p.contains("012") {
        12
    } else if p.contains("p10") || p.contains("010") {
        10
    } else if p.contains("p9") || p.contains("009") {
        9
    } else {
        8
    }
}

/// Короткое имя видеокодека для оверлея (`H265/HEVC`, `H264/AVC`).
///
/// mpv в `video-codec` отдаёт длинную строку с расшифровкой
/// (напр. `hevc - H.265 / HEVC ...`), а в оверлее нужен только кодек.
/// Размеры (`1920x1080`) в скобках дорисовывает фронтенд — их не трогаем.
pub(crate) fn normalize_video_codec(raw: &str) -> String {
    let short = raw
        .split(" - ")
        .next()
        .unwrap_or("")
        .split(['[', '('])
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match short.as_str() {
        "" => String::new(),
        "hevc" | "h265" | "h.265" => "H265/HEVC".to_string(),
        "h264" | "h.264" | "avc" | "avc1" => "H264/AVC".to_string(),
        "av1" | "av01" => "AV1".to_string(),
        "vp9" => "VP9".to_string(),
        "vp8" => "VP8".to_string(),
        "mpeg4" | "mp4v" => "MPEG-4".to_string(),
        "mpeg2video" | "mpeg2" => "MPEG-2".to_string(),
        "mpeg1video" | "mpeg1" => "MPEG-1".to_string(),
        "vc1" | "vc-1" => "VC-1".to_string(),
        "theora" => "Theora".to_string(),
        "prores" | "prores_aw" | "prores_ks" | "prores_lt" | "prores_hq" => {
            "ProRes".to_string()
        }
        "dnxhd" => "DNxHD".to_string(),
        "mjpeg" => "MJPEG".to_string(),
        "ffv1" => "FFV1".to_string(),
        other => other.to_ascii_uppercase(),
    }
}

/// Разрядность цвета (бит на канал).
///
/// `plane-depth` иногда отражает глубину *выхода* VO (8 после дитеринга),
/// а исходник — 10-битный. Берём максимум plane-depth и глубины из
/// пиксельных форматов — чинит кейс «пишет 8, а по факту 10».
pub(crate) fn resolve_bit_depth(
    plane_depth_str: &str,
    pixfmts: &[&str],
) -> String {
    let plane = plane_depth_str.trim().parse::<u32>().unwrap_or(0);
    let fmt = pixfmts
        .iter()
        .map(|f| parse_pixfmt_depth(f))
        .max()
        .unwrap_or(0);
    match plane.max(fmt) {
        0 => "—".to_string(),
        depth => format!("{depth}-bit"),
    }
}

#[tauri::command]
pub fn get_media_info(
    state: State<'_, PlayerState>,
    live_bitrate: State<'_, crate::commands::LiveVideoBitrateService>,
) -> Result<MediaInfo, String> {
    let mpv = &state.mpv;
    let current_path =
        mpv.get_property_string("path").unwrap_or_default();
    let position = mpv
        .get_property_double("time-pos")
        .unwrap_or(0.0);
    // Размеры окна можно использовать только после того, как проверяемые
    // свойства относятся к тому же файлу, что и текущий путь.
    let output_status = mpv.video_output_status_for(&current_path);
    if output_status.width > 0 && output_status.height > 0 {
        crate::window_aspect_ratio::set_current_aspect_ratio(
            output_status.width as f64 / output_status.height as f64,
        );
    } else if current_path.is_empty() {
        crate::window_aspect_ratio::reset_aspect_ratio();
    }

    let duration = mpv.get_property_double("duration").unwrap_or(0.0);
    let file_size = mpv.get_property_double("file-size").unwrap_or(0.0);
    let total_bitrate = if duration > 0.0 {
        (file_size * 8.0) / duration
    } else {
        0.0
    };

    let gamma = mpv
        .get_property_string("video-params/gamma")
        .unwrap_or_default();
    let colormatrix = mpv
        .get_property_string("video-params/colormatrix")
        .unwrap_or_default();
    let primaries = mpv
        .get_property_string("video-params/primaries")
        .unwrap_or_default();
    let plane_depth_str = mpv
        .get_property_string("video-params/plane-depth")
        .unwrap_or_default();
    let pixel_format = mpv
        .get_property_string("video-params/pixelformat")
        .unwrap_or_default();
    // При аппаратном декодировании (d3d11va/hwdec) настоящий формат исходника
    // часто лежит в hw-pixelformat (напр. `p010`), а `pixelformat`/`plane-depth`
    // уже отражают программный фолбэк или выход VO (8 бит после дитеринга).
    let hw_pixel_format = mpv
        .get_property_string("video-params/hw-pixelformat")
        .unwrap_or_default();

    let hdr_info = resolve_hdr_info(&gamma, &colormatrix);
    let color_space = resolve_color_space(&primaries, &colormatrix);
    let bit_depth =
        resolve_bit_depth(&plane_depth_str, &[&pixel_format, &hw_pixel_format]);
    let (audio_codec, audio_channels) = mpv.get_active_audio_info();
    let audio_disabled = audio_codec.is_empty() && audio_channels.is_empty();

    let title = if super::streaming::is_remote_source(&current_path) {
        mpv.get_property_string("media-title")
            .map(|t| t.trim().to_string())
            .ok()
            .filter(|t| *t != current_path)
            .unwrap_or_default()
    } else {
        String::new()
    };

    Ok(MediaInfo {
        path: current_path.clone(),
        title,
        duration,
        position,
        frame: mpv
            .get_property_double("estimated-frame-number")
            .unwrap_or(0.0) as i64,
        frame_count: mpv
            .get_property_double("estimated-frame-count")
            .unwrap_or(0.0) as i64,
        fps: mpv
            .get_property_double("container-fps")
            .unwrap_or(0.0),
        width: output_status.width,
        height: output_status.height,
        video_track: output_status.video_track,
        has_video: output_status.has_video,
        video_ready: output_status.ready,
        video_codec: normalize_video_codec(
            &mpv.get_property_string("video-codec").unwrap_or_default(),
        ),
        audio_codec,
        paused: mpv
            .get_property_string("pause")
            .unwrap_or_default()
            == "yes",
        speed: mpv
            .get_property_double("speed")
            .unwrap_or(1.0),
        volume: mpv
            .get_property_double("volume")
            .unwrap_or(100.0),
        file_size,
        audio_channels,
        audio_bitrate: if audio_disabled {
            0.0
        } else {
            let ab = mpv
                .get_property_double("audio-bitrate")
                .unwrap_or(0.0);
            if ab > 0.0 {
                ab
            } else {
                mpv.get_property_double(
                    "packet-audio-bitrate",
                )
                .unwrap_or(0.0)
            }
        },
        video_bitrate: {
            let current_vid = mpv
                .get_property_string("vid")
                .ok()
                .and_then(|s| s.trim().parse::<i64>().ok());
            live_bitrate
                .peek_cached_bitrate(&current_path, current_vid, position)
                .unwrap_or_else(|| {
                    let vb = mpv
                        .get_property_double("video-bitrate")
                        .unwrap_or(0.0);
                    if vb > 0.0 {
                        vb
                    } else {
                        mpv.get_property_double(
                            "packet-video-bitrate",
                        )
                        .unwrap_or(0.0)
                    }
                })
        },
        total_bitrate,
        hdr_info,
        dropped_frames: mpv
            .get_property_double(
                "vo-delayed-frame-count",
            )
            .unwrap_or(0.0) as i64,
        color_space,
        bit_depth,
        pixel_format,
    })
}

/// Легкое получение динамического состояния плеера для частого поллинга.
#[tauri::command]
pub fn get_playback_state(
    state: State<'_, PlayerState>,
    live_bitrate: State<'_, crate::commands::LiveVideoBitrateService>,
) -> Result<PlaybackState, String> {
    let mut snapshot = state.mpv.get_playback_state_snapshot()?;
    state.ebu128.observe(&state.mpv, &snapshot.path, &snapshot.current_aid);
    let current_vid = snapshot.current_vid.trim().parse::<i64>().ok();
    if let Some(exact_bps) = live_bitrate.peek_cached_bitrate(
        &snapshot.path,
        current_vid,
        snapshot.position,
    ) {
        snapshot.video_bitrate = exact_bps;
    }
    Ok(snapshot)
}

/// Получение фактических размеров сконфигурированного видеовыхода.
#[tauri::command]
pub fn get_video_dimensions(
    state: State<'_, PlayerState>,
) -> Result<(i64, i64), String> {
    let mpv = &state.mpv;
    let current_path =
        mpv.get_property_string("path").unwrap_or_default();
    let status = mpv.video_output_status_for(&current_path);
    if status.width > 0 && status.height > 0 {
        crate::window_aspect_ratio::set_current_aspect_ratio(
            status.width as f64 / status.height as f64,
        );
    } else if current_path.is_empty() {
        crate::window_aspect_ratio::reset_aspect_ratio();
    }
    Ok((status.width, status.height))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_hdr_info() {
        assert_eq!(resolve_hdr_info("pq", "bt.2020"), "HDR10");
        assert_eq!(resolve_hdr_info("smpte2084", "bt.2020"), "HDR10");
        assert_eq!(resolve_hdr_info("hlg", "bt.2020"), "HLG");
        assert_eq!(resolve_hdr_info("dovi", "bt.2020"), "Dolby Vision");
        assert_eq!(resolve_hdr_info("linear", "bt.2020"), "HDR (BT.2020)");
        assert_eq!(resolve_hdr_info("bt.1886", "bt.709"), "SDR");
        assert_eq!(resolve_hdr_info("", ""), "SDR");
    }

    #[test]
    fn test_resolve_color_space() {
        assert_eq!(resolve_color_space("bt.2020", "bt.2020"), "BT.2020");
        assert_eq!(resolve_color_space("bt.709", ""), "BT.709");
        assert_eq!(resolve_color_space("dci-p3", ""), "DCI-P3");
        assert_eq!(resolve_color_space("display-p3", ""), "DCI-P3");
        assert_eq!(resolve_color_space("smpte170m", ""), "BT.601");
        assert_eq!(resolve_color_space("bt.601", ""), "BT.601");
        assert_eq!(resolve_color_space("", "bt.709"), "BT.709");
        assert_eq!(resolve_color_space("adobe-rgb", ""), "ADOBE-RGB");
        assert_eq!(resolve_color_space("", ""), "—");
    }

    #[test]
    fn test_normalize_video_codec() {
        assert_eq!(
            normalize_video_codec("hevc - H.265 / HEVC"),
            "H265/HEVC"
        );
        assert_eq!(
            normalize_video_codec("h264 - H.264 / AVC / MPEG-4 AVC"),
            "H264/AVC"
        );
        assert_eq!(normalize_video_codec("av1"), "AV1");
        assert_eq!(normalize_video_codec("vp9"), "VP9");
        assert_eq!(normalize_video_codec("mpeg4"), "MPEG-4");
        assert_eq!(normalize_video_codec("mpeg2video"), "MPEG-2");
        assert_eq!(normalize_video_codec(""), "");
        // Неизвестный кодек — верхний регистр короткого имени без расшифровки.
        assert_eq!(
            normalize_video_codec("svq3 - Sorenson Vector Quantizer 3"),
            "SVQ3"
        );
    }

    #[test]
    fn test_resolve_bit_depth() {
        let r = |plane: &str, fmts: &[&str]| resolve_bit_depth(plane, fmts);
        assert_eq!(r("10", &["yuv420p"]), "10-bit");
        assert_eq!(r("8", &["yuv420p"]), "8-bit");
        assert_eq!(r("0", &["yuv420p10le"]), "10-bit");
        assert_eq!(r("", &["p010"]), "10-bit");
        assert_eq!(r("", &["yuv420p12le"]), "12-bit");
        assert_eq!(r("", &["yuv420p16le"]), "16-bit");
        assert_eq!(r("", &["yuv420p"]), "8-bit");
        assert_eq!(r("", &["", ""]), "—");
        // Баг «пишет 8, а по факту 10»: plane-depth — выход VO после
        // дитеринга, исходник — 10-битный. Берём максимум.
        assert_eq!(r("8", &["yuv420p10le"]), "10-bit");
        assert_eq!(r("8", &["yuv420p12le"]), "12-bit");
        assert_eq!(r("8", &["yuv420p", "p010"]), "10-bit");
        assert_eq!(r("0", &["yuv420p", "p010"]), "10-bit");
        // `yuv410p`/`yuv411p` — 8-битные, цифры в имени не глубина.
        assert_eq!(r("", &["yuv410p"]), "8-bit");
        assert_eq!(r("", &["yuv411p"]), "8-bit");
    }
}
