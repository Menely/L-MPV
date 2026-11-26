# L-MPV для Linux (Arch)

Linux-сборка L-MPV из ветки `build-linux-arch`. Интерфейс и функции те же, что в
Windows-версии; видео выводится через libmpv render API (OpenGL) под прозрачным
WebKitGTK, поэтому плеер работает и в Wayland (Hyprland, niri, KDE, GNOME), и в X11.

## Зависимости

```bash
sudo pacman -S --needed mpv ffmpeg libmediainfo webkit2gtk-4.1 gtk3
# YouTube и другие сайты по ссылке:
sudo pacman -S --needed yt-dlp deno
# аудио-визуализатор (monitor-поток PipeWire/PulseAudio):
sudo pacman -S --needed libpulse
```

Если yt-dlp/deno не установлены, плеер при первом открытии ссылки предложит скачать
их в свою папку (`streaming/`) с проверкой SHA-256.

## Установка из архива

```bash
tar -xzf L-MPV-v*-linux-x86_64.tar.gz
cd L-MPV-v*-linux-x86_64
./install.sh
```

`install.sh` ставит плеер в `~/.local/opt/l-mpv`, создаёт команду `l-mpv` в
`~/.local/bin`, ярлык в меню приложений и назначает L-MPV плеером по умолчанию.
Root не нужен. Удаление: `~/.local/opt/l-mpv/uninstall.sh`.

Без установки плеер запускается прямо из распакованной папки: `./l-mpv [файл|ссылка]`.
Настройки, история и логи хранятся рядом с бинарником (портативный режим, как в Windows).

## Плеер по умолчанию

- при установке: `install.sh` вызывает `l-mpv --register-file-associations`;
- из плеера: Настройки → Система → «Ассоциации файлов»;
- отменить: `l-mpv --unregister-file-associations` (убирает L-MPV из `~/.config/mimeapps.list`).

## Сборка из исходников

```bash
sudo pacman -S --needed rust nodejs npm webkit2gtk-4.1 gtk3 mpv
./l-mpv-linux/build.sh
```

Результат: `l-mpv-linux/dist/L-MPV-v<версия>-linux-x86_64.tar.gz` и `.sha256`.

## Отличия от Windows-версии

| Функция | Linux |
|---|---|
| Вывод видео | libmpv render API → GtkGLArea (Wayland/X11), аппаратное декодирование VA-API/NVDEC |
| Звук | PipeWire → PulseAudio → ALSA |
| Аудио-визуализатор | monitor-источник вывода по умолчанию через `parec` |
| YouTube-стриминг | системные yt-dlp/deno из PATH или скачанные в `streaming/` |
| Ассоциации файлов | `.desktop` + `xdg-mime` |
| AI-апскейл (TensorRT) | недоступен: движок и модели собраны только под Windows |
| Автообновление | отключено: релизы на GitHub собраны под Windows |
| Пункт в контекстном меню Проводника | не применимо |
