import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const STOP_TIMEOUT_SECONDS = 10;

function readLine(stream) {
    return new Promise((resolve, reject) => stream.read_line_async(GLib.PRIORITY_DEFAULT, null,
        (input, result) => {
            try {
                resolve(input.read_line_finish_utf8(result)[0]);
            } catch (error) {
                reject(error);
            }
        }));
}

class Helper {
    constructor(argv) {
        this.proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDIN_PIPE |
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        this.stdin = this.proc.get_stdin_pipe();
        this.stdout = new Gio.DataInputStream({base_stream: this.proc.get_stdout_pipe()});
        this.writing = Promise.resolve();
        this.exited = false;
        this.stopping = false;
        this.timer = null;
        this.done = new Promise(resolve => this.proc.wait_async(null, (proc, result) => {
            proc.wait_finish(result);
            this.exited = true;
            if (this.timer) {
                GLib.Source.remove(this.timer);
                this.timer = null;
            }
            resolve(proc.get_successful());
        }));
        const stderr = new Gio.DataInputStream({base_stream: this.proc.get_stderr_pipe()});
        this.error = (async () => {
            let last = '';
            for (let line; (line = await readLine(stderr)) !== null;) {
                if (line)
                    last = line;
            }
            return last;
        })();
    }

    readLine() {
        return readLine(this.stdout);
    }

    send(line) {
        if (this.exited)
            return;
        const bytes = new GLib.Bytes(new TextEncoder().encode(`${line}\n`));
        this.writing = this.writing.then(() => new Promise(resolve =>
            this.stdin.write_bytes_async(bytes, GLib.PRIORITY_DEFAULT, null, (stream, result) => {
                try {
                    stream.write_bytes_finish(result);
                } catch (error) {
                    if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.BROKEN_PIPE))
                        console.error(error);
                }
                resolve();
            })));
    }

    stop() {
        if (this.exited || this.stopping)
            return;
        this.stopping = true;
        this.send('stop');
        this.timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, STOP_TIMEOUT_SECONDS, () => {
            this.timer = null;
            this.proc.force_exit();
            return GLib.SOURCE_REMOVE;
        });
    }
}

export class HelperProcesses {
    constructor(dir) {
        this.dir = dir;
        this.running = new Set();
    }

    start(script, args) {
        const helper = new Helper(['gjs', '-m', GLib.build_filenamev([this.dir, script]), ...args]);
        this.running.add(helper);
        helper.done.then(() => this.running.delete(helper));
        return helper;
    }

    stopAll() {
        for (const helper of this.running)
            helper.stop();
    }
}
