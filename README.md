# Light Capture

A GNOME Shell extension for quick area screenshots, simple annotations and screen recordings.
Supports GNOME Shell 46, 47, 48, 49 and 50.

## Features

- Drag over an area to copy it to the clipboard and save it to `Pictures/Screenshots`.
- Edit an area screenshot before copying or saving it: freehand, ellipse, arrow, rectangle and text,
  with a color and a stroke width picker. The selection can be resized from its corners.
- Record a whole monitor, a single window or a dragged area to `Videos/Screencasts` as WebM.
- Optional microphone audio, mouse pointer and click highlight in recordings.
- Optional click sounds mixed into the finished video.

## Shortcuts

| Shortcut | Action |
| --- | --- |
| `Print` | Select an area and open the editor (replaces the GNOME screenshot UI on the desktop; it is restored when the extension is disabled) |
| `Ctrl` + `Print` | Select an area, copy and save it without the editor |
| `Ctrl` + `Shift` + `Print` | Start or stop recording a monitor |

All recording and screenshot actions are also available from the camera icon in the top bar.

## Optional dependency: ffmpeg

Click sounds are added after recording with `ffmpeg`. The option is off by default.
Without ffmpeg the video is saved without click sounds, and the option is disabled in the settings.

```sh
sudo apt install ffmpeg      # Debian, Ubuntu
sudo dnf install ffmpeg      # Fedora (RPM Fusion)
```

Window recording needs the GStreamer PipeWire plugin (`gstreamer1.0-pipewire` on Debian and Ubuntu),
which GNOME installs by default.

## Screen lock

GNOME disables extensions while the screen is locked. Any running recording stops and is saved when
the screen locks. Click sounds are not added to a recording that was stopped this way.

## License

GPL-2.0-or-later. See [LICENSE](LICENSE).
