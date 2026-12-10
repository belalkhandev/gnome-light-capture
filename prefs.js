import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gst from 'gi://Gst?version=1.0';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class LightCapturePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({title: 'Settings', icon_name: 'preferences-system-symbolic'});
        window.add(page);
        function group(title) {
            const section = new Adw.PreferencesGroup({title});
            page.add(section);
            return section;
        }
        function toggle(section, key, title) {
            const row = new Adw.SwitchRow({title});
            section.add(row);
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            return row;
        }
        function choice(section, key, title, options, subtitle = '') {
            const row = new Adw.ComboRow({title, subtitle,
                model: Gtk.StringList.new(options.map(([, label]) => label))});
            const values = options.map(([value]) => value);
            const read = () => {
                const value = typeof values[0] === 'number' ? settings.get_int(key) : settings.get_string(key);
                row.selected = Math.max(0, values.indexOf(value));
            };
            read();
            row.connect('notify::selected', () => {
                const value = values[row.selected];
                if (typeof value === 'number')
                    settings.set_int(key, value);
                else
                    settings.set_string(key, value);
            });
            const handler = settings.connect(`changed::${key}`, read);
            row.connect('destroy', () => settings.disconnect(handler));
            section.add(row);
            return row;
        }
        const screenshots = group('Screenshots');
        toggle(screenshots, 'shutter-sound', 'Play shutter sound');
        toggle(screenshots, 'select-windows', 'Click a window to select it');
        toggle(screenshots, 'show-magnifier', 'Show magnifier while selecting');
        const recording = group('Recordings');
        recording.description = 'Changes apply when you start a recording.';
        toggle(recording, 'record-mic', 'Record microphone');
        toggle(recording, 'record-system-sound', 'Record system sound').subtitle =
            'What you hear from the speakers, mixed with the microphone when both are on.';
        choice(recording, 'record-countdown', 'Countdown before recording',
            [[0, 'Off'], [3, '3 seconds'], [5, '5 seconds']]);
        toggle(recording, 'show-record-frame', 'Show a frame around the area or window').subtitle =
            'Drawn just outside, so it is not in the video.';
        toggle(recording, 'show-record-extras', 'Mute and discard buttons in the top bar');
        toggle(recording, 'show-click-ripple', 'Show click ripples');
        toggle(recording, 'draw-while-recording', 'Draw while recording').subtitle =
            'A pen button in the top bar, or Ctrl+Alt+P. Shows in screen and area recordings.';
        toggle(recording, 'draw-fade', 'Fade drawings after 3 seconds');
        toggle(recording, 'show-cursor', 'Include mouse pointer');
        choice(recording, 'video-quality', 'Video quality', [
            ['standard', 'Standard'], ['high', 'High'], ['best', 'Best'],
        ], 'Higher quality keeps text sharper when things move, and makes bigger files.');
        choice(recording, 'video-framerate', 'Frame rate', [[30, '30 fps'], [60, '60 fps']],
            '60 fps is smoother, and uses more CPU and disk space.');
        const noise = choice(recording, 'noise-reduction', 'Reduce background noise', [
            ['off', 'Off'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'],
        ], 'Cleans up fan, hum and hiss in the microphone.');
        Gst.init(null);
        if (!Gst.ElementFactory.find('webrtcdsp')) {
            noise.sensitive = false;
            noise.subtitle = 'Install gstreamer1.0-plugins-bad to reduce microphone noise.';
        }
        const clicks = toggle(recording, 'click-sound', 'Add click sounds to video');
        if (!GLib.find_program_in_path('ffmpeg')) {
            clicks.sensitive = false;
            clicks.subtitle = 'Install ffmpeg to add click sounds.';
        }

        const about = new Adw.PreferencesPage({title: 'About', icon_name: 'dialog-information-symbolic'});
        window.add(about);
        const info = new Adw.PreferencesGroup({title: this.metadata.name, description: this.metadata.description});
        about.add(info);
        info.add(new Adw.ActionRow({title: 'Version', subtitle: String(this.metadata['version-name'])}));
        const shortcuts = new Adw.PreferencesGroup({title: 'Desktop shortcuts'});
        about.add(shortcuts);
        const shellKeys = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
        for (const [title, keys] of [
            ['Start monitor recording, or stop any recording', settings.get_strv('record-monitor')],
            ['Pause or resume recording', settings.get_strv('pause-recording')],
            ['Draw on screen while recording', settings.get_strv('draw-on-screen')],
            ['Select and edit', shellKeys.get_strv('show-screenshot-ui')],
            ['Select, copy and save', settings.get_strv('quick-area-screenshot')],
            ['Repeat the last area', shellKeys.get_strv('screenshot')],
        ]) {
            const subtitle = keys.map(key => {
                const [valid, code, mods] = Gtk.accelerator_parse(key);
                return valid ? Gtk.accelerator_get_label(code, mods) : key;
            }).join(', ') || 'Unassigned';
            shortcuts.add(new Adw.ActionRow({title, subtitle, use_markup: false}));
        }
    }
}
