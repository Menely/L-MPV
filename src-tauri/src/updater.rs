mod transaction;
use transaction::{build_transactional_update_bat, UpdateSession, UpdateStaging};

use serde::{Deserialize, Serialize};

use tauri::Emitter;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct UpdateResumeSession {
    pub path: String,
    pub position: f64,
    pub paused: bool,
}

struct StagedUpdateState {
    staging: UpdateStaging,
    current_exe_name: String,
    staged_files: Vec<String>,
    target_version: String,
}

static STAGED_UPDATE: std::sync::OnceLock<std::sync::Mutex<Option<StagedUpdateState>>> =
    std::sync::OnceLock::new();

fn get_staged_update_lock() -> &'static std::sync::Mutex<Option<StagedUpdateState>> {
    STAGED_UPDATE.get_or_init(|| std::sync::Mutex::new(None))
}

fn update_resume_file_path(exe_dir: &std::path::Path) -> std::path::PathBuf {
    exe_dir.join("config").join("update_resume.json")
}

/// Saves the active video and timestamp before restarting after an update.
fn save_update_resume_session(
    exe_dir: &std::path::Path,
    session: &UpdateResumeSession,
) {
    let path = update_resume_file_path(exe_dir);
    if let Some(parent) = path.parent() {
        if let Err(err) = std::fs::create_dir_all(parent) {
            crate::logging::log_warn(
                "updater",
                &format!("Не удалось создать каталог для update_resume.json: {err}"),
            );
            return;
        }
    }
    match serde_json::to_string(session) {
        Ok(json) => {
            if let Err(err) = std::fs::write(&path, json) {
                crate::logging::log_warn(
                    "updater",
                    &format!("Не удалось сохранить update_resume.json: {err}"),
                );
            }
        }
        Err(err) => {
            crate::logging::log_warn(
                "updater",
                &format!("Не удалось сериализовать update_resume.json: {err}"),
            );
        }
    }
}

/// One-shot read and delete of the saved video session after an update restart.
pub fn take_update_resume_session(
    exe_dir: &std::path::Path,
) -> Option<UpdateResumeSession> {
    let path = update_resume_file_path(exe_dir);
    if !path.is_file() {
        return None;
    }
    let content = std::fs::read_to_string(&path).ok();
    let _ = std::fs::remove_file(&path);
    content.and_then(|raw| serde_json::from_str::<UpdateResumeSession>(&raw).ok())
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_notes: String,
    pub download_url: String,
    pub asset_name: String,
    pub published_at: String,
    pub release_url: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct UpdateProgress {
    pub downloaded: u64,
    pub total: u64,
    pub percentage: f64,
}

#[derive(Deserialize, Debug, Clone)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
    size: Option<u64>,
}

#[derive(Deserialize, Debug, Clone)]
struct GitHubRelease {
    tag_name: String,
    html_url: Option<String>,
    body: Option<String>,
    published_at: Option<String>,
    assets: Vec<GitHubAsset>,
}

/// Release integrity manifest published alongside the binaries.
///
/// What this provides: failure when the manifest is missing, rejection of truncated or
/// tampered files, protection against download interruption, CDN cache issues, and accidental
/// disk file corruption.
///
/// What this does NOT provide: the manifest sits in the same release as the binaries,
/// so it does not protect against an attacker with write access to the repository —
/// they could rewrite both the files and the manifest. That scenario requires
/// a signing key embedded in the binary, not a manifest in the release.
#[derive(Serialize, Deserialize, Debug, Clone)]
struct ChecksumManifest {
    algorithm: String,
    files: std::collections::BTreeMap<String, String>,
}

/// Manifest filename in the GitHub release.
const CHECKSUM_ASSET_NAME: &str = "checksums.json";

fn compare_numeric_id(a: &str, b: &str) -> std::cmp::Ordering {
    let trimmed_a = a.trim_start_matches('0');
    let trimmed_b = b.trim_start_matches('0');
    trimmed_a
        .len()
        .cmp(&trimmed_b.len())
        .then_with(|| trimmed_a.cmp(trimmed_b))
}

fn compare_prerelease(curr: Option<&str>, latest: Option<&str>) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    match (curr, latest) {
        (None, None) => Ordering::Equal,
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (Some(c), Some(l)) => {
            let mut c_iter = c.split('.');
            let mut l_iter = l.split('.');
            loop {
                match (c_iter.next(), l_iter.next()) {
                    (None, None) => return Ordering::Equal,
                    (None, Some(_)) => return Ordering::Less,
                    (Some(_), None) => return Ordering::Greater,
                    (Some(ci), Some(li)) => {
                        let c_num = !ci.is_empty() && ci.bytes().all(|b| b.is_ascii_digit());
                        let l_num = !li.is_empty() && li.bytes().all(|b| b.is_ascii_digit());
                        let ord = match (c_num, l_num) {
                            (true, true) => compare_numeric_id(ci, li),
                            (true, false) => Ordering::Less,
                            (false, true) => Ordering::Greater,
                            (false, false) => ci.cmp(li),
                        };
                        if ord != Ordering::Equal {
                            return ord;
                        }
                    }
                }
            }
        }
    }
}

fn split_semver(version: &str) -> (&str, Option<&str>) {
    let trimmed = version.trim().trim_start_matches(['v', 'V']);
    let without_build = trimmed.split('+').next().unwrap_or(trimmed);
    match without_build.split_once('-') {
        Some((core, pre)) if !pre.is_empty() => (core, Some(pre)),
        Some((core, _)) => (core, None),
        None => (without_build, None),
    }
}

fn is_newer_semver(current: &str, latest: &str) -> bool {
    let (curr_core, curr_pre) = split_semver(current);
    let (late_core, late_pre) = split_semver(latest);

    let parse_parts = |s: &str| -> Vec<u64> {
        s.split('.')
            .filter_map(|p| {
                let digits: String = p.chars().take_while(|c| c.is_ascii_digit()).collect();
                digits.parse::<u64>().ok()
            })
            .collect()
    };

    let curr_parts = parse_parts(curr_core);
    let late_parts = parse_parts(late_core);

    let max_len = curr_parts.len().max(late_parts.len());
    for i in 0..max_len {
        let c = curr_parts.get(i).copied().unwrap_or(0);
        let l = late_parts.get(i).copied().unwrap_or(0);
        if l > c {
            return true;
        } else if l < c {
            return false;
        }
    }
    compare_prerelease(curr_pre, late_pre) == std::cmp::Ordering::Less
}

/// Checks whether a release file is a valid portable update component.
///
/// Strictly excludes any installers (NSIS/MSI, names containing setup, installer, x64, x86, arm64).
/// Allows only the main player binary (l-mpv.exe), ffmpeg.exe,
/// and system dynamic libraries (.dll).
fn is_portable_update_asset(name: &str) -> bool {
    // Structural validation: the name comes from the GitHub response and is interpolated
    // into the write path, so validation must be structural rather than only
    // an allowlist. Reject path separators, relative names,
    // reserved prefixes, and control characters.
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        || name.contains(':')
        || name.contains("..")
        || name.starts_with('.')
        || name.chars().any(|c| c.is_control())
    {
        return false;
    }

    let lower = name.to_lowercase();

    // Strictly exclude any installers and deployment packages
    let is_installer = lower.contains("setup")
        || lower.contains("installer")
        || lower.ends_with(".msi")
        || lower.contains("_x64")
        || lower.contains("_x86")
        || lower.contains("_arm64")
        || lower.contains("-nsis")
        || lower.contains("_nsis");

    if is_installer {
        return false;
    }

    // The manifest is verified separately and is not an updatable component
    if lower == CHECKSUM_ASSET_NAME {
        return false;
    }

    // Allow only the target executable l-mpv.exe, ffmpeg, and dynamic libraries
    lower == "l-mpv.exe"
        || lower == "ffmpeg.exe"
        || (lower.ends_with(".dll") && !lower.contains("setup"))
}

use tokio::io::AsyncWriteExt;

const REPO_API_URL: &str = "https://api.github.com/repos/Menely/L-MPV/releases/latest";
const REPO_ALL_RELEASES_URL: &str = "https://api.github.com/repos/Menely/L-MPV/releases?per_page=30";

/// Resolves the application working folder (executable directory)
fn get_app_dir() -> Result<std::path::PathBuf, String> {
    std::env::current_exe()
        .map_err(|e| format!("Не удалось определить путь к exe: {}", e))?
        .parent()
        .map(|p| p.to_path_buf())
        .ok_or_else(|| "Не удалось определить директорию приложения".to_string())
}

/// Creates a configured HTTP client for fast API requests (version checks)
fn create_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("L-MPV-Updater")
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Не удалось инициализировать HTTP-клиент API: {}", e))
}

/// Creates an HTTP client with an extended timeout for downloading binary files (dll/exe)
fn create_download_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("L-MPV-Updater-Download")
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(900))
        .build()
        .map_err(|e| format!("Не удалось инициализировать HTTP-клиент загрузки: {}", e))
}


/// Converts a GitHubRelease response into the L-MPV UpdateInfo model
fn release_to_update_info(release: GitHubRelease, current_version: &str) -> UpdateInfo {
    let latest_version = release.tag_name.clone();
    let portable_assets: Vec<GitHubAsset> = release
        .assets
        .into_iter()
        .filter(|a| is_portable_update_asset(&a.name))
        .collect();

    let has_update = is_newer_semver(current_version, &latest_version) && !portable_assets.is_empty();
    let download_url = if !portable_assets.is_empty() {
        "smart-portable-update".to_string()
    } else {
        String::new()
    };
    let asset_name = if !portable_assets.is_empty() {
        format!("Файлов для обновления: {}", portable_assets.len())
    } else {
        String::new()
    };
    let release_url = release.html_url.unwrap_or_else(|| {
        format!("https://github.com/Menely/L-MPV/releases/tag/{}", release.tag_name)
    });

    UpdateInfo {
        current_version: current_version.to_string(),
        latest_version,
        has_update,
        release_notes: release.body.unwrap_or_default(),
        download_url,
        asset_name,
        published_at: release.published_at.unwrap_or_default(),
        release_url,
    }
}

/// Fetches metadata for the latest release from the GitHub repository
async fn fetch_latest_github_release(client: &reqwest::Client) -> Result<GitHubRelease, String> {
    let response = client
        .get(REPO_API_URL)
        .send()
        .await
        .map_err(|e| format!("Ошибка подключения к GitHub API: {}", e))?;

    if !response.status().is_success() {
        return Err(format!("GitHub API вернул статус: {}", response.status()));
    }

    response
        .json()
        .await
        .map_err(|e| format!("Ошибка разбора ответа GitHub API: {}", e))
}

/// Fetches metadata for a specific release by its tag (e.g., "v2.5.0")
async fn fetch_github_release_by_tag(client: &reqwest::Client, tag: &str) -> Result<GitHubRelease, String> {
    let clean_tag = if tag.starts_with('v') || tag.starts_with('V') {
        tag.to_string()
    } else {
        format!("v{}", tag)
    };
    let url = format!("https://api.github.com/repos/Menely/L-MPV/releases/tags/{}", clean_tag);
    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Ошибка подключения к GitHub API: {}", e))?;

    if !response.status().is_success() {
        return Err(format!("Не удалось получить релиз {}: статус {}", clean_tag, response.status()));
    }

    response
        .json()
        .await
        .map_err(|e| format!("Ошибка разбора ответа GitHub API: {}", e))
}

/// Built-in database of reference BLAKE3 hashes for historical releases (v2.0.0 .. v2.5.6)
/// published before the mandatory `checksums.json` manifest was introduced.
///
/// Enables safe downgrades to past stable media player versions
/// without manually modifying old releases on GitHub servers.
pub fn get_legacy_checksums(tag: &str) -> Option<std::collections::BTreeMap<String, String>> {
    let clean = tag.trim_start_matches(['v', 'V']);
    let entries: &[(&str, &str)] = match clean {
        "2.5.6" => &[("l-mpv.exe", "e5bea75ccff3887e637103dbac88b95c77a0f1886862fca4c02b483a05f5161a")],
        "2.5.5" => &[("l-mpv.exe", "748c65ded76f0b2d01bcee0ea5a33f1a0607984c46e227630bee068cdf6db336")],
        "2.5.4" => &[("l-mpv.exe", "db4e92363cdffe7702af035a4af04214bf413e4eb0a86a7120700fd7693cbb5a")],
        "2.5.3" => &[
            ("l-mpv.exe", "13419db2c0a3e19085587b59655e0272bbf3459d43beba932a32d5c2f2073775"),
            ("libmpv-2.dll", "42b6ff86d31100ea6792a3f1ee00b017ccdea5cb232a650c53624f3a52032b7a"),
            ("mediainfo.dll", "e517e8cfa3068b95f637a326df13ca59dd660d0d913b2eeaa38b3065c0ff8434"),
        ],
        "2.5.2" => &[
            ("l-mpv.exe", "bd6099d4c427f10534ef34585d4798a2cf5af534197b718e5c808412dd53e602"),
            ("libmpv-2.dll", "42b6ff86d31100ea6792a3f1ee00b017ccdea5cb232a650c53624f3a52032b7a"),
            ("mediainfo.dll", "e517e8cfa3068b95f637a326df13ca59dd660d0d913b2eeaa38b3065c0ff8434"),
        ],
        "2.5.1" => &[
            ("l-mpv.exe", "4fa1b689486b1a3a6831d12daa0a1a69c53792eae2de7d1050de4821910b145c"),
            ("libmpv-2.dll", "42b6ff86d31100ea6792a3f1ee00b017ccdea5cb232a650c53624f3a52032b7a"),
            ("mediainfo.dll", "e517e8cfa3068b95f637a326df13ca59dd660d0d913b2eeaa38b3065c0ff8434"),
        ],
        "2.5.0" => &[
            ("l-mpv.exe", "93ea4ecd3eed778b110f7864a903bbb60630a04c8d949fcfec66732300540fc4"),
            ("libmpv-2.dll", "42b6ff86d31100ea6792a3f1ee00b017ccdea5cb232a650c53624f3a52032b7a"),
            ("mediainfo.dll", "e517e8cfa3068b95f637a326df13ca59dd660d0d913b2eeaa38b3065c0ff8434"),
        ],
        "2.0.1" => &[
            ("l-mpv.exe", "c005c26354de02c5415983d3ff02ab2e285e492487a352859a8ac20794d7a698"),
            ("libmpv-2.dll", "42b6ff86d31100ea6792a3f1ee00b017ccdea5cb232a650c53624f3a52032b7a"),
            ("mediainfo.dll", "6efdbbff42f4fac3535eeddd61a1b12faf3c29c97b647ca5856375ccc278ad99"),
        ],
        "2.0.0" => &[
            ("l-mpv.exe", "4dd9925670b9643bc9a5ed6820430a09633425f8a5e2c78a140dab7f8ac23b11"),
            ("libmpv-2.dll", "42b6ff86d31100ea6792a3f1ee00b017ccdea5cb232a650c53624f3a52032b7a"),
            ("mediainfo.dll", "6efdbbff42f4fac3535eeddd61a1b12faf3c29c97b647ca5856375ccc278ad99"),
        ],
        _ => return None,
    };
    Some(entries.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())
}

/// Loads and parses the release integrity manifest.
///
/// First checks for `checksums.json` in the release assets.
/// If missing, checks the built-in table of verified hashes
/// for historical versions (for downgrading to past stable releases).
async fn fetch_checksum_manifest(
    client: &reqwest::Client,
    release: &GitHubRelease,
) -> Result<ChecksumManifest, String> {
    let asset = release
        .assets
        .iter()
        .find(|a| a.name.to_lowercase() == CHECKSUM_ASSET_NAME);

    let asset = match asset {
        Some(a) => a,
        None => {
            if let Some(legacy_files) = get_legacy_checksums(&release.tag_name) {
                eprintln!(
                    "L-MPV: использована встроенная база контрольных сумм для релиза {}",
                    release.tag_name
                );
                crate::logging::log_warn(
                    "updater",
                    &format!(
                        "Использована встроенная база контрольных сумм для релиза {} (манифест отсутствует)",
                        release.tag_name
                    ),
                );
                return Ok(ChecksumManifest {
                    algorithm: "blake3".to_string(),
                    files: legacy_files,
                });
            }
            return Err(format!(
                "В релизе {} нет файла {}. Обновление прервано: без манифеста \
                 целостности скачанные файлы нельзя проверить.",
                release.tag_name, CHECKSUM_ASSET_NAME
            ));
        }
    };

    let response = client
        .get(&asset.browser_download_url)
        .send()
        .await
        .map_err(|e| format!("Не удалось скачать манифест целостности: {}", e))?;

    if !response.status().is_success() {
        return Err(format!(
            "Манифест целостности недоступен: статус {}",
            response.status()
        ));
    }

    let manifest: ChecksumManifest = response
        .json()
        .await
        .map_err(|e| format!("Не удалось разобрать манифест целостности: {}", e))?;

    if !manifest.algorithm.eq_ignore_ascii_case("blake3") {
        return Err(format!(
            "Неподдерживаемый алгоритм проверки целостности: {}",
            manifest.algorithm
        ));
    }

    if manifest.files.is_empty() {
        return Err("Манифест целостности пуст.".to_string());
    }

    Ok(manifest)
}

async fn fetch_latest_release_internal() -> Result<UpdateInfo, String> {
    let current_version = env!("CARGO_PKG_VERSION");
    let client = create_http_client()?;
    let release = fetch_latest_github_release(&client).await?;
    Ok(release_to_update_info(release, current_version))
}

/// Fetches the list of all available L-MPV media player releases from GitHub
#[tauri::command]
pub async fn get_available_releases() -> Result<Vec<UpdateInfo>, String> {
    let current_version = env!("CARGO_PKG_VERSION");
    let client = create_http_client()?;
    let response = client
        .get(REPO_ALL_RELEASES_URL)
        .send()
        .await
        .map_err(|e| format!("Ошибка подключения к GitHub API: {}", e))?;

    if !response.status().is_success() {
        return Err(format!("GitHub API вернул статус: {}", response.status()));
    }

    let releases: Vec<GitHubRelease> = response
        .json()
        .await
        .map_err(|e| format!("Ошибка разбора списка релизов: {}", e))?;

    Ok(releases
        .into_iter()
        .map(|r| release_to_update_info(r, current_version))
        .collect())
}

#[tauri::command]
pub async fn check_launch_and_update() -> Result<Option<UpdateInfo>, String> {
    let mut should_check = false;

    if get_app_dir().is_ok() {
        let current_version = env!("CARGO_PKG_VERSION");
        let settings = crate::commands::AppSettings::update_portable(
            |settings| {
                if settings.last_version != current_version {
                    settings.last_version = current_version.to_string();
                    settings.launch_count = 0;
                    settings.postponed_until_launch = 0;
                }

                settings.launch_count = settings.launch_count.saturating_add(1);
                if settings.postponed_until_launch > 0 {
                    if settings.launch_count >= settings.postponed_until_launch {
                        settings.postponed_until_launch = 0;
                        should_check = true;
                    }
                } else if settings.launch_count.is_multiple_of(2) {
                    should_check = true;
                }
            },
        )?;
        println!("L-MPV запуск №{}", settings.launch_count);
    }

    if !should_check {
        return Ok(None);
    }

    match fetch_latest_release_internal().await {
        Ok(info) if info.has_update => {
            println!("Обнаружено обновление: {}", info.latest_version);
            Ok(Some(info))
        }
        Ok(_) => Ok(None),
        Err(e) => {
            eprintln!("Фоновая проверка обновлений не удалась (оффлайн): {}", e);
            crate::logging::log_warn(
                "updater",
                &format!("Фоновая проверка обновлений не удалась (оффлайн): {e}"),
            );
            Ok(None)
        }
    }
}

#[tauri::command]
pub async fn check_for_updates() -> Result<UpdateInfo, String> {
    let info = fetch_latest_release_internal().await?;

    // If an update is found during an explicit manual check by the user,
    // reset the snooze counter because a manual request cancels the pause timer.
    if info.has_update
        && crate::commands::AppSettings::load_portable()
            .postponed_until_launch
            > 0
    {
        if let Err(error) = crate::commands::AppSettings::update_portable(
            |settings| {
                settings.postponed_until_launch = 0;
            },
        ) {
            eprintln!(
                "L-MPV: не удалось сбросить откладывание обновления: {}",
                error
            );
            crate::logging::log_warn(
                "updater",
                &format!("Не удалось сбросить откладывание обновления: {error}"),
            );
        } else {
            println!("L-MPV: сброшен счётчик откладывания обновлений после ручной проверки");
        }
    }

    Ok(info)
}

/// Snoozes update checks for the next 15 application launches.
#[tauri::command]
pub fn postpone_update() -> Result<(), String> {
    let settings = crate::commands::AppSettings::update_portable(
        |settings| {
            settings.postponed_until_launch =
                settings.launch_count.saturating_add(15);
        },
    )?;
    println!(
        "L-MPV: проверка обновлений отложена на 15 запусков (до запуска №{})",
        settings.postponed_until_launch
    );
    Ok(())
}

/// Internal helper to download and verify update files into a staging folder without immediately closing the player.
async fn prepare_and_stage_update(
    app: &tauri::AppHandle,
    tag: Option<String>,
) -> Result<StagedUpdateState, String> {
    let api_client = create_http_client()?;
    let release = match tag.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        Some(target_tag) => fetch_github_release_by_tag(&api_client, target_tag).await?,
        None => fetch_latest_github_release(&api_client).await?,
    };

    let portable_assets: Vec<GitHubAsset> = release
        .assets
        .iter()
        .filter(|a| is_portable_update_asset(&a.name))
        .cloned()
        .collect();

    if portable_assets.is_empty() {
        return Err("В релизе не найдено файлов для портативного обновления (.exe, .dll)".to_string());
    }

    // Manifest is downloaded before binaries: if it is missing, do not download anything.
    let manifest = fetch_checksum_manifest(&api_client, &release).await?;

    let mut seen_keys: std::collections::HashSet<String> = std::collections::HashSet::new();
    for asset in &portable_assets {
        let key = asset.name.to_lowercase();
        if !manifest.files.contains_key(&key) {
            return Err(format!(
                "Файл {} отсутствует в манифесте целостности. Обновление прервано.",
                asset.name
            ));
        }
        if !seen_keys.insert(key) {
            return Err(
                "В релизе два файла с одинаковым именем без учёта регистра. \
                 Обновление прервано, иначе сверка была бы неоднозначной."
                    .to_string(),
            );
        }
    }

    let exe_dir = get_app_dir()?;
    let staging = UpdateStaging::create(&exe_dir)
        .map_err(|e| format!("Не удалось создать папку обновления: {e}"))?;
    let updates_dir = staging.path().to_owned();

    let manifest_json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("Не удалось подготовить манифест обновления: {e}"))?;
    tokio::fs::write(updates_dir.join(CHECKSUM_ASSET_NAME), manifest_json)
        .await
        .map_err(|e| format!("Не удалось сохранить манифест обновления: {e}"))?;

    let total_bytes: u64 = portable_assets.iter().map(|a| a.size.unwrap_or(0)).sum();
    let mut downloaded_bytes: u64 = 0;
    let mut last_percentage: f64 = 0.0;
    let mut last_emitted_bytes: u64 = 0;

    let download_client = create_download_http_client()?;

    for asset in &portable_assets {
        let file_path = updates_dir.join(&asset.name);

        let outcome: Result<(), String> = async {
            let mut asset_resp = download_client
                .get(&asset.browser_download_url)
                .send()
                .await
                .map_err(|e| format!("Не удалось начать загрузку {}: {}", asset.name, e))?;

            if !asset_resp.status().is_success() {
                return Err(format!(
                    "Ошибка скачивания {}: {}",
                    asset.name,
                    asset_resp.status()
                ));
            }

            let mut file = tokio::fs::File::create(&file_path)
                .await
                .map_err(|e| format!("Не удалось создать файл {}: {}", asset.name, e))?;

            let mut hasher = blake3::Hasher::new();
            let mut written_for_asset: u64 = 0;

            while let Some(chunk) = asset_resp
                .chunk()
                .await
                .map_err(|e| format!("Ошибка чтения потока {}: {}", asset.name, e))?
            {
                file.write_all(&chunk)
                    .await
                    .map_err(|e| format!("Ошибка записи файла {}: {}", asset.name, e))?;

                hasher.update(&chunk);
                written_for_asset += chunk.len() as u64;
                downloaded_bytes += chunk.len() as u64;

                let percentage = if total_bytes > 0 {
                    ((downloaded_bytes as f64 / total_bytes as f64) * 100.0).clamp(0.0, 100.0)
                } else {
                    0.0
                };

                let should_emit = if total_bytes > 0 {
                    (percentage - last_percentage).abs() >= 0.5
                        || downloaded_bytes >= total_bytes
                } else {
                    downloaded_bytes.saturating_sub(last_emitted_bytes) >= 256 * 1024
                };

                if should_emit {
                    last_percentage = percentage;
                    last_emitted_bytes = downloaded_bytes;
                    let _ = app.emit(
                        "update-download-progress",
                        UpdateProgress {
                            downloaded: downloaded_bytes,
                            total: total_bytes,
                            percentage,
                        },
                    );
                }
            }
            file.flush()
                .await
                .map_err(|e| format!("Ошибка финализации файла {}: {}", asset.name, e))?;

            if let Some(expected_size) = asset.size {
                if written_for_asset != expected_size {
                    return Err(format!(
                        "Файл {} повреждён при загрузке: ожидалось {} байт, получено {}. \
                         Обновление прервано.",
                        asset.name, expected_size, written_for_asset
                    ));
                }
            }

            let expected_hash = manifest
                .files
                .get(&asset.name.to_lowercase())
                .ok_or_else(|| format!("Нет хэша для {}", asset.name))?;
            let actual_hash = hasher.finalize().to_hex().to_string();

            if !actual_hash.eq_ignore_ascii_case(expected_hash) {
                return Err(format!(
                    "Контрольная сумма файла {} не совпадает с манифестом релиза. \
                     Ожидалось {}, получено {}. Файл удалён, обновление прервано.",
                    asset.name, expected_hash, actual_hash
                ));
            }

            eprintln!("L-MPV: {} проверен (blake3 {})", asset.name, actual_hash);
            crate::logging::log_info(
                "updater",
                &format!("{} проверен (blake3 {})", asset.name, actual_hash),
            );
            if total_bytes == 0 && downloaded_bytes > last_emitted_bytes {
                last_emitted_bytes = downloaded_bytes;
                let _ = app.emit(
                    "update-download-progress",
                    UpdateProgress {
                        downloaded: downloaded_bytes,
                        total: 0,
                        percentage: 0.0,
                    },
                );
            }
            Ok(())
        }
        .await;

        if let Err(error) = outcome {
            let _ = tokio::fs::remove_file(&file_path).await;
            return Err(error);
        }
    }

    let current_exe_name = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
        .unwrap_or_else(|| "l-mpv.exe".to_string());

    if !current_exe_name.eq_ignore_ascii_case("l-mpv.exe") {
        let default_exe = updates_dir.join("l-mpv.exe");
        if default_exe.exists() {
            tokio::fs::rename(&default_exe, updates_dir.join(&current_exe_name))
                .await
                .map_err(|e| format!("Не удалось подготовить обновление переименованного EXE: {e}"))?;
        }
    }

    let mut staged_files: Vec<String> = portable_assets
        .iter()
        .map(|a| {
            if a.name.eq_ignore_ascii_case("l-mpv.exe")
                && !current_exe_name.eq_ignore_ascii_case("l-mpv.exe")
            {
                current_exe_name.clone()
            } else {
                a.name.clone()
            }
        })
        .collect();
    if updates_dir.join(CHECKSUM_ASSET_NAME).exists() {
        staged_files.push(CHECKSUM_ASSET_NAME.to_string());
    }
    staged_files.sort();
    staged_files.dedup();

    Ok(StagedUpdateState {
        staging,
        current_exe_name,
        staged_files,
        target_version: release.tag_name,
    })
}

/// Launches the transactional script that applies the staged update.
///
/// Borrows `state` mutably so a failed script write or spawn does not drop
/// `UpdateStaging` and delete the downloaded update directory.
fn apply_staged_state(
    state: &mut StagedUpdateState,
    restart_after: bool,
) -> Result<(), String> {
    let updates_dir = state.staging.path().to_owned();
    let bat_path = updates_dir.join("update.bat");
    let bat_content = build_transactional_update_bat(
        &state.current_exe_name,
        &state.staged_files,
        restart_after,
    );
    std::fs::write(&bat_path, bat_content)
        .map_err(|e| format!("Не удалось создать update.bat: {e}"))?;

    let apply_path = updates_dir.join("apply.ps1");
    std::fs::write(&apply_path, include_str!("updater/apply.ps1"))
        .map_err(|e| format!("Не удалось создать скрипт применения обновления: {e}"))?;

    let mut cmd = std::process::Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
        .arg(&apply_path)
        .arg("-StagingDirectory")
        .arg(&updates_dir);
    cmd.current_dir(&updates_dir);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd.spawn()
        .map_err(|e| format!("Не удалось запустить скрипт обновления: {e}"))?;
    state.staging.hand_off();
    Ok(())
}

fn matches_staged_tag(existing: &StagedUpdateState, requested_tag: Option<&str>) -> bool {
    requested_tag
        .map(|t| {
            t.trim_start_matches(['v', 'V'])
                .eq_ignore_ascii_case(existing.target_version.trim_start_matches(['v', 'V']))
        })
        .unwrap_or(true)
}

fn restore_staged_update(staged: StagedUpdateState) {
    if let Ok(mut guard) = get_staged_update_lock().lock() {
        if guard.is_none() {
            *guard = Some(staged);
        }
    }
}

/// Spawns the updater script first, then persists resume state, shuts down all
/// background workers synchronously, and exits. If spawning fails, restores the
/// staged update without touching playback state or background services.
async fn finalize_and_restart(
    app: &tauri::AppHandle,
    mut staged: StagedUpdateState,
) -> Result<(), String> {
    use tauri::Manager;
    if let Err(err) = apply_staged_state(&mut staged, true) {
        restore_staged_update(staged);
        return Err(err);
    }

    if let Some(state) = app.try_state::<crate::commands::PlayerState>() {
        let current_path = state.mpv.get_property_string("path").unwrap_or_default();
        if !current_path.trim().is_empty() && std::path::Path::new(&current_path).exists() {
            let position = state.mpv.get_property_double("time-pos").unwrap_or(0.0).max(0.0);
            let paused = state.mpv.get_property_bool("pause").unwrap_or(false);
            crate::commands::save_current_playback_position(&state);
            if let Ok(exe_dir) = get_app_dir() {
                save_update_resume_session(
                    &exe_dir,
                    &UpdateResumeSession {
                        path: current_path,
                        position,
                        paused,
                    },
                );
            }
        }
    }

    crate::commands::save_history_to_disk();
    crate::commands::flush_screenshots_manifest();
    crate::analytics::flush_to_disk();

    // Stop all background services so no child process holds locks on the binaries being replaced.
    if let Some(thumbs) = app.try_state::<crate::commands::ThumbnailService>() {
        thumbs.shutdown();
    }
    if let Some(bitrate) = app.try_state::<crate::commands::LiveVideoBitrateService>() {
        bitrate.shutdown();
    }
    if let Some(heatmap) = app.try_state::<crate::commands::HeatmapTaskManager>() {
        heatmap.abort_current().await;
    }
    crate::upscale::shutdown_active_processes();

    std::process::exit(0);
}

/// Background download and preparation of an update without interrupting video playback.
#[tauri::command]
pub async fn download_and_stage_update(
    app: tauri::AppHandle,
    tag: Option<String>,
) -> Result<String, String> {
    let _session = UpdateSession::acquire()?;
    let requested_tag = tag.as_deref().map(str::trim).filter(|t| !t.is_empty());

    // Return immediately if the requested version is already staged; otherwise clear
    // any previous staged version so a failed switch never silently installs it on exit.
    if let Ok(mut guard) = get_staged_update_lock().lock() {
        if let Some(existing) = guard.as_ref() {
            if matches_staged_tag(existing, requested_tag) && existing.staging.path().is_dir() {
                let ver = existing.target_version.clone();
                let _ = app.emit("update-staged-ready", &ver);
                return Ok(ver);
            }
        }
        *guard = None;
    }

    let staged = prepare_and_stage_update(&app, requested_tag.map(str::to_owned)).await?;
    let target_version = staged.target_version.clone();

    if let Ok(mut guard) = get_staged_update_lock().lock() {
        *guard = Some(staged);
    }

    let _ = app.emit("update-staged-ready", &target_version);
    Ok(target_version)
}

/// Returns the version of an already downloaded and ready-to-apply update (if any).
#[tauri::command]
pub fn get_staged_update_version() -> Option<String> {
    get_staged_update_lock()
        .lock()
        .ok()
        .and_then(|guard| {
            guard
                .as_ref()
                .filter(|s| s.staging.path().is_dir())
                .map(|s| s.target_version.clone())
        })
}

/// Applies the staged update with an immediate restart and preserves the current video.
#[tauri::command]
pub async fn restart_and_apply_update(app: tauri::AppHandle) -> Result<(), String> {
    let staged = get_staged_update_lock()
        .lock()
        .map_err(|e| e.to_string())?
        .take()
        .ok_or_else(|| "Подготовленное обновление не найдено".to_string())?;
    finalize_and_restart(&app, staged).await
}

/// Removes stale temporary `.updates-*` folders left over from abnormally terminated sessions.
pub fn prune_stale_staging_dirs(exe_dir: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(exe_dir) else {
        return;
    };
    let current_pid_prefix = format!(".updates-{}-", std::process::id());
    let now = std::time::SystemTime::now();
    let max_age = std::time::Duration::from_secs(600);

    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        if !name.starts_with(".updates-") || name.starts_with(&current_pid_prefix) {
            continue;
        }
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let is_stale = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|mtime| now.duration_since(mtime).ok())
            .is_some_and(|age| age >= max_age);
        if is_stale {
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}

/// Applies the staged update on normal player exit (without restarting).
pub fn apply_staged_update_on_exit() -> Result<bool, String> {
    let staged = match get_staged_update_lock().lock() {
        Ok(mut guard) => guard.take(),
        Err(_) => None,
    };
    let Some(mut staged) = staged else {
        return Ok(false);
    };
    if let Err(err) = apply_staged_state(&mut staged, false) {
        restore_staged_update(staged);
        return Err(err);
    }
    Ok(true)
}

#[tauri::command]
pub async fn download_and_install_update(
    app: tauri::AppHandle,
    _download_url: String,
    _asset_name: String,
    tag: Option<String>,
) -> Result<(), String> {
    let _session = UpdateSession::acquire()?;
    let staged = prepare_and_stage_update(&app, tag).await?;
    finalize_and_restart(&app, staged).await
}

#[cfg(test)]
mod tests {
    use super::{
        is_portable_update_asset, is_newer_semver, save_update_resume_session,
        take_update_resume_session, UpdateResumeSession, CHECKSUM_ASSET_NAME,
    };

    #[test]
    fn сессия_видео_после_перезапуска_сохраняется_и_очищается_после_чтения() {
        let dir = std::env::temp_dir().join(format!(
            "lmpv-resume-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let session = UpdateResumeSession {
            path: r"D:\Videos\Film.mkv".to_string(),
            position: 123.45,
            paused: true,
        };
        save_update_resume_session(&dir, &session);

        let loaded = take_update_resume_session(&dir).expect("сессия обязана прочитаться");
        assert_eq!(loaded.path, session.path);
        assert!((loaded.position - 123.45).abs() < 0.001);
        assert!(loaded.paused);

        assert!(
            take_update_resume_session(&dir).is_none(),
            "повторное чтение не должно восстанавливать видео второй раз"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn принимает_только_ожидаемые_компоненты() {
        assert!(is_portable_update_asset("l-mpv.exe"));
        assert!(is_portable_update_asset("ffmpeg.exe"));
        assert!(is_portable_update_asset("libmpv-2.dll"));
        assert!(is_portable_update_asset("mediainfo.dll"));
    }

    #[test]
    fn отклоняет_инсталляторы_и_мусор() {
        assert!(!is_portable_update_asset("L-MPV-Setup-x64.exe"));
        assert!(!is_portable_update_asset("l-mpv-installer.exe"));
        assert!(!is_portable_update_asset("setup.msi"));
        assert!(!is_portable_update_asset("l-mpv_x64.exe"));
        assert!(!is_portable_update_asset("l-mpv-arm64.exe"));
        assert!(!is_portable_update_asset("notes.txt"));
        assert!(!is_portable_update_asset(""));
    }

    #[test]
    fn отклоняет_обход_пути() {
        // The name comes from the GitHub response and is interpolated into the write path,
        // so structural names must be rejected regardless
        // of the extension allowlist.
        assert!(!is_portable_update_asset("../evil.dll"));
        assert!(!is_portable_update_asset("../../windows/system32/evil.dll"));
        assert!(!is_portable_update_asset("sub/dir/evil.dll"));
        assert!(!is_portable_update_asset("sub\\dir\\evil.dll"));
        assert!(!is_portable_update_asset("C:evil.dll"));
        assert!(!is_portable_update_asset(".hidden.dll"));
        assert!(!is_portable_update_asset("evil.dll\u{0}txt"));
    }

    #[test]
    fn манифест_не_считается_обновляемым_компонентом() {
        assert!(!is_portable_update_asset(CHECKSUM_ASSET_NAME));
        assert!(!is_portable_update_asset("Checksums.JSON"));
    }

    #[test]
    fn сравнение_версий_по_семверу() {
        assert!(is_newer_semver("2.5.7", "v2.5.8"));
        assert!(is_newer_semver("2.5.7", "2.6.0"));
        assert!(is_newer_semver("2.9.9", "2.10.0"));
        assert!(!is_newer_semver("2.5.7", "2.5.7"));
        assert!(!is_newer_semver("2.6.0", "2.5.9"));
        assert!(!is_newer_semver("2.5.7", "v2.5.6"));
        assert!(is_newer_semver("2.8.5-beta.1", "2.8.5"));
        assert!(!is_newer_semver("2.8.5", "2.8.5-beta.1"));
        assert!(is_newer_semver("2.8.5-alpha.2", "2.8.5-alpha.10"));
        assert!(is_newer_semver("2.8.5-1", "2.8.5-alpha"));
        assert!(is_newer_semver("2.8.5-alpha", "2.8.5-alpha.1"));
        assert!(!is_newer_semver("2.8.5+build.1", "2.8.5+build.2"));
        assert!(is_newer_semver(
            "2.8.5-alpha.99999999999999999999999999",
            "2.8.5-alpha.100000000000000000000000000"
        ));
    }

    /// Control vector: if the blake3 dependency is ever tampered with,
    /// verification in auto-update becomes meaningless. An empty string yields
    /// the official BLAKE3 hash from the specification.
    #[test]
    fn blake3_даёт_эталонный_хеш_пустого_входа() {
        let hash = blake3::hash(b"").to_hex().to_string();
        assert_eq!(
            hash,
            "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262"
        );
    }

    #[test]
    fn проверка_наличия_хэшей_для_исторических_релизов() {
        use super::get_legacy_checksums;

        let v256 = get_legacy_checksums("v2.5.6").expect("v2.5.6 обязан присутствовать");
        assert!(v256.contains_key("l-mpv.exe"));

        let v253 = get_legacy_checksums("2.5.3").expect("2.5.3 без v обязан резолвиться");
        assert!(v253.contains_key("l-mpv.exe"));
        assert!(v253.contains_key("libmpv-2.dll"));
        assert!(v253.contains_key("mediainfo.dll"));

        let v200 = get_legacy_checksums("v2.0.0").expect("v2.0.0 обязан присутствовать");
        assert!(v200.contains_key("l-mpv.exe"));

        assert!(get_legacy_checksums("v9.9.9").is_none());
    }

}
