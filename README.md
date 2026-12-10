# Light Capture

A GNOME Shell extension for quick area screenshots, simple annotations and screen recordings.
Supports GNOME Shell 46, 47, 48, 49 and 50.

![Annotating an area screenshot](screenshots/editor.png)

| | |
| --- | --- |
| ![Top bar menu](screenshots/menu.png) | ![Choosing what to record](screenshots/record-choice.png) |
| ![Pause, resume or stop a running recording](screenshots/recording-paused.png) | ![Each monitor shows its number while you choose one](screenshots/monitors.png) |

## Requirements

- GNOME Shell 46, 47, 48, 49 or 50.
- Screenshots, the editor, pins and the magnifier need nothing else.
- Recording and a few optional features use these packages. Each one is optional: without it,
  Light Capture falls back or turns that feature off and tells you in its settings.

| Package (Debian, Ubuntu) | What it is for | Without it |
| --- | --- | --- |
| `gstreamer1.0-plugins-ugly` | H.264 MP4 video with the x264 encoder (best quality) | OpenH264 if installed, otherwise WebM video |
| `gstreamer1.0-libav` | AAC microphone audio in MP4 | Opus audio |
| `gstreamer1.0-plugins-bad` | Reduce background noise in the microphone; the OpenH264 encoder | The noise option is disabled |
| `gstreamer1.0-pipewire` | Window recordings (installed with GNOME) | Window recording does not start |
| `ffmpeg` | Click sounds in recordings | The click sound option is disabled |
| `tesseract-ocr` | Copy text from a screenshot | The Copy text button is hidden |

Install everything at once:

```sh
sudo apt install gstreamer1.0-plugins-ugly gstreamer1.0-libav gstreamer1.0-plugins-bad \
    gstreamer1.0-pipewire ffmpeg tesseract-ocr
```

On Fedora the packages are `gstreamer1-plugins-ugly`, `gstreamer1-libav` and `ffmpeg` (from RPM Fusion),
`gstreamer1-plugins-bad-free`, `pipewire-gstreamer` and `tesseract`.
Tesseract reads English by default; add a language pack such as `tesseract-ocr-deu` for other languages.

## Installation

### 1. Download

Download [light-capture@belalkhandev.github.io.shell-extension.zip](https://github.com/belalkhandev/gnome-light-capture/raw/main/light-capture@belalkhandev.github.io.shell-extension.zip),
or from a terminal:

```sh
wget https://github.com/belalkhandev/gnome-light-capture/raw/main/light-capture@belalkhandev.github.io.shell-extension.zip
```

### 2. Install

```sh
gnome-extensions install --force light-capture@belalkhandev.github.io.shell-extension.zip
```

### 3. Restart GNOME Shell

- **Wayland** (default on most systems): log out and log back in.
- **X11**: press `Alt` + `F2`, type `r` and press `Enter`.

### 4. Enable

```sh
gnome-extensions enable light-capture@belalkhandev.github.io
```

You can also turn it on in the **Extensions** app. A camera icon appears in the top bar.

### Update

Download the new zip and repeat steps 2 and 3.

### Uninstall

```sh
gnome-extensions uninstall light-capture@belalkhandev.github.io
```

### Build from source

```sh
git clone https://github.com/belalkhandev/gnome-light-capture.git
cd gnome-light-capture
gnome-extensions pack --force $(ls *.js | grep -vx -e extension.js -e prefs.js | sed 's/^/--extra-source=/') \
    --extra-source=LICENSE --extra-source=README.md .
```

This creates the zip in the same folder; install it with step 2.

## Troubleshooting

### The extension is listed but will not enable

`gnome-extensions enable` runs without an error and the extension shows up in the **Extensions** app,
but it does not turn on and `gnome-extensions info` shows:

```
Enabled: No
State: INITIALIZED
```

This usually means user extensions are switched off for the whole system: the main
**Extensions** switch at the top of the **Extensions** app (or Extension Manager) is off.
While it is off, GNOME does not load any extension you installed yourself, even after you enable it.
Check it with:

```sh
gsettings get org.gnome.shell disable-user-extensions
```

If this prints `true`, turn user extensions back on:

```sh
gsettings set org.gnome.shell disable-user-extensions false
```

You can also turn on the main **Extensions** switch in the app. The extension then starts right away,
without logging out, and `gnome-extensions info light-capture@belalkhandev.github.io` shows
`Enabled: Yes` and `State: ACTIVE`.

## Features

- Drag over an area to copy it to the clipboard and save it to `Pictures/Screenshots`.
- The screen is frozen the moment you press the shortcut, so open menus and popups
  (like a web app's "More" menu) stay in the screenshot.
- Edit an area screenshot before copying or saving it: pen, highlighter, line, arrow, rectangle,
  ellipse, text, numbered steps and blur (to hide private details), with a color picker and
  a 1, 2, 3, 5 or 8 px line width. The width starts at 2 px and is remembered.
- Move the selected area with the hand tool or the arrow keys, and resize it from its corners or sides.
  Moving the area clears what you drew; `Ctrl` + `Z` brings it back.
- Undo and redo, a size readout and a dimmed background outside the area.
  The toolbar follows the system accent color (GNOME 47 and later).
- The toolbar starts with the main tools. The ⋯ button shows the rest (select, highlighter, line,
  ellipse, numbered steps, blur, line width, redo, copy text and pin).
- To choose a different area, drag outside the current one or press `Print` again.
  Your drawings are cleared, and `Ctrl` + `Z` brings them back.
- Optional: turn on "Click a window to select it" in the settings to click a window and select exactly
  its frame (double-click selects the whole monitor). It is off by default; while it is off, pressing
  `Print` shows no overlay until you drag an area.
- A magnifier shows the pixels under the pointer 8× larger while you select or resize (`Z` turns it on or off).
- Select tool: click one drawing to move it or delete it without undoing the others.
- Pin a screenshot to the screen: it floats above your windows. Drag it to move it and scroll to resize it.
  Hovering shows two buttons: ⋮ opens Edit (add or change drawings), Copy text, Copy and Save, and × closes it.
- Blur private details automatically: one click (or `Shift` + `B`) finds email addresses, phone numbers and
  card numbers in the area and blurs them. Names, dates and amounts stay readable, and `Ctrl` + `Z` undoes it.
  Uses Tesseract, on your computer.
- Copy the text in the area to the clipboard, read on your computer with Tesseract
  (`sudo apt install tesseract-ocr`; the button only shows when it is installed).
- Take a screenshot after a 3, 5 or 10 second delay from the top bar menu, for tooltips and menus
  that close when you press a key. The countdown shows next to the top bar icon.
- Repeat the last area with `Shift` + `Print`, for before and after shots.
- The saved notification has Open folder, Edit again (with your drawings) and Delete buttons.
- Pick any color: the last swatch opens a color picker with a hex field (for example `#12ab34`).
  The chosen color and line width are remembered.
- While recording, the top bar shows a red stop button with the elapsed time (one click stops and saves)
  and an orange pause button. Paused time is left out of the video and the timer.
- Choose the video quality (Standard, High or Best) and the frame rate (30 or 60 fps) in the settings.
- Reduce background noise in the microphone (Off, Low, Medium or High) with WebRTC noise suppression,
  which also filters out low rumble. It runs on your computer and needs `gstreamer1.0-plugins-bad`.
- Record to `Videos/Screencasts` as MP4 (H.264) at the full native resolution. "Start recording" in the
  top bar menu opens a compact bar at the bottom of the screen: Screen, Window and Area (or `S`, `W`, `A`),
  switches for the microphone, system sound and the countdown (Off, 3 or 5 seconds), a red Record button
  and ×. The screen under the pointer is chosen at start, so one click on Record records it; click a window
  or drag an area to record those instead. It opens in the mode you used last. `Enter` records, `Esc` closes.
- `Ctrl` + `Shift` + `Print` records a whole monitor right away; with more than one monitor,
  each screen shows its number while you choose.
- Pause and resume a recording from the top bar menu or with `Ctrl` + `Alt` + `Print`.
- Record the microphone, the computer's sound (what you hear from the speakers), or both mixed into one track.
- A 3, 2, 1 countdown before recording starts (Off, 3 or 5 seconds; `Esc` cancels).
- A red frame just outside the recorded area or window shows what is being recorded; it is not in the video.
- While recording, the top bar also has a microphone button to mute and unmute, and a discard button
  that asks once ("Discard?") and then stops without saving.
- The "Recording saved" notification shows the length and size, with Play, Show in Files, Copy and Delete buttons.
- Draw on the screen while recording, for screen and area recordings: the pen button next to the timer or
  `Ctrl` + `Alt` + `P` brings up pen, highlighter, arrow, box and ellipse in four colors. Marks fade after
  3 seconds (or stay until Clear when fading is off). Done or `Esc` gives the mouse back to your apps.
- Optional mouse pointer and a red ring on each click in recordings.
- Every one of these can be turned on or off in the settings.
- Optional click sounds mixed into the finished video.

## Shortcuts

| Shortcut | Action |
| --- | --- |
| `Print` | Select an area and open the editor (replaces the GNOME screenshot UI on the desktop; it is restored when the extension is disabled) |
| `Ctrl` + `Print` | Select an area, copy and save it without the editor |
| `Shift` + `Print` | Open the editor on the last area again (replaces GNOME's instant full-screen shot on the desktop; it is restored when the extension is disabled) |
| `Ctrl` + `Shift` + `Print` | Start recording a monitor, or stop the running recording (screen, window or area) |
| `Ctrl` + `Alt` + `Print` | Pause or resume the running recording; the paused time is left out of the video |
| `Ctrl` + `Alt` + `P` | Draw on the screen during a screen or area recording (press again, `Esc` or Done to stop) |

In the screenshot editor:

| Shortcut | Action |
| --- | --- |
| `Ctrl` + `C` | Copy the selected area to the clipboard and close the editor |
| `Ctrl` + `S` | Save the selected area to `Pictures/Screenshots`, copy it and close the editor |
| `Shift` + `Ctrl` + `C` | Copy the text in the area (needs Tesseract) |
| `Ctrl` + `P` | Pin the area to the screen |
| `Shift` + `B` | Blur email addresses, phone numbers and card numbers (needs Tesseract) |
| `Ctrl` + `Z` / `Shift` + `Ctrl` + `Z` | Undo / redo |
| `H` | Hand: drag to move the selected area |
| `V` | Select: click a drawing, drag to move it, `Delete` to remove it |
| `Z` | Turn the magnifier on or off |
| `P`, `M`, `L`, `A`, `R`, `E`, `T`, `N`, `B` | Pen, highlighter, line, arrow, rectangle, ellipse, text, numbered step, blur |
| `C`, `W` | Choose the color or the line width |
| Arrow keys | Move the area (or the selected drawing) by 1 px, or 10 px with `Shift` |
| `Print` | Choose a new area on the same frozen screen |
| `Esc` | Close the editor without saving |

Hover over a toolbar button to see its name and shortcut.

All recording and screenshot actions are also available from the camera icon in the top bar.

## Video format

Recordings are H.264 MP4 files encoded at constant quality, which plays everywhere.
The x264 encoder from `gstreamer1.0-plugins-ugly` gives the best results; OpenH264 from
`gstreamer1.0-plugins-bad` is used when x264 is missing, and WebM (VP8 and Opus) when neither is installed.

| Quality | x264 setting | Use it for |
| --- | --- | --- |
| Standard | quality 18, superfast | Smallest files |
| High (default) | quality 14, veryfast | Sharper text while scrolling and moving windows, about 1.5 to 2 times the size |
| Best | quality 10, veryfast | Close to lossless, about 3 times the size |

60 fps makes scrolling and pointer movement smoother, and uses more CPU and about twice the disk space.
Video is only encoded when the screen changes, so a still screen takes very little space at any setting.

Window recordings follow the window when it moves. Resizing a window during a window recording
can leave the picture at the old size, because that is how the compositor streams windows;
use an area recording for windows you need to resize.

Click sounds are added after recording with `ffmpeg`. The option is off by default.

## Screen lock

GNOME disables extensions while the screen is locked. Any running recording stops and is saved when
the screen locks. Click sounds are not added to a recording that was stopped this way.

## License

GPL-2.0-or-later. See [LICENSE](LICENSE).
