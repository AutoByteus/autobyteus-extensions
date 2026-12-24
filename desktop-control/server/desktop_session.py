"""Desktop Control's session program: the only part that touches the desktop.

The extension (index.mjs, beside this file) runs it with `/usr/bin/python3 -I -B`, one process per job, and talks
with it in JSON lines on stdin and stdout, one object per line. It speaks to the desktop through the XDG desktop
portals (RemoteDesktop, ScreenCast, Clipboard) and the portal's permission store, never through GNOME's private
interfaces. It needs only Ubuntu's own packages. The permission's token travels over stdin and stdout, never argv.
Its parts: this file (the messages and the portal session), desktop_bus.py (the bus, "check" and "forget") and
desktop_clipboard.py (pasting).

The first line is the job:
  {"do": "check"}
      -> {"supported": bool, "missing": [apt package, ...], "words": {...}}, then it exits. It opens no window.
  {"do": "forget", "restoreToken": token}
      -> {"done": true} (also when the desktop holds no such permission), or {"done": false, "message"}; it exits.
  {"do": "session", "appId": id, "restoreToken": token or null, "promptSeconds": n}
      One portal session, under the app id given, which the program registers before it asks the portal for anything.
      Without a token the desktop honours under that id, GNOME's permission window appears; it is open for at most
      promptSeconds.
      -> {"event": "started", "restoreToken": token}       (it replaces the token that was sent)
      -> {"event": "ended", "reason", "message"?, "turnOn"?, "restoreToken"?}, then it exits.

The reasons of "ended":
  before "started": permissionGone (the permission store no longer holds the token; no window was opened),
                    cancelled, noAnswer, incomplete ("turnOn" names what was off), screenGone, locked,
                    stopped (the user pressed the top bar's sign during the warm-up), failed.
                    "restoreToken" is given when the desktop already returned one.
  after "started":  locked, stopped (the user pressed the top bar's sign), failed, ended.

After "started", one command at a time:
  {"id": n, "do": "view", "path": file}  -> {"id": n, "ok": true, "width", "height"}
      writes the screen to `file` as a PNG whose longest side is at most MAX_SIDE.
  {"id": n, "do": "act", "action": {...}} -> {"id": n, "ok": true}
      or {"id": n, "refused": "outside_picture" or "not_pasted", "message"}
      Actions: click {x, y, button, count}, drag {x, y, toX, toY}, scroll {x, y, direction, steps},
      type {text, terminal}, keys {keysyms: [...]}. Positions are pixels of the pictures "view" writes.
      Before anything is sent, the screen is read once: gone or of another size, the program ends with "failed".
  {"do": "end"}                          -> "ended" with reason "ended".

A command that fails has no answer of its own: the program ends with "failed" and a message. Closing stdin ends
the program. No message carries typed text or the token (except the token fields above).
"""
import json
import os
import sys
import uuid
from collections import deque

# `-I` leaves this folder off the path; the two other parts of the program are in it.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import desktop_bus as desktop  # noqa: E402
from desktop_clipboard import Clipboard  # noqa: E402

# Set by run_session(): PyGObject is not loaded for "check", which reports it when it is missing.
GLib = Gst = GdkPixbuf = None

MAX_SIDE = 1568
KEYBOARD_AND_POINTER, MONITOR, CURSOR_IN_PICTURE, UNTIL_REVOKED = 3, 1, 2, 2
BUTTONS = {'left': 272, 'right': 273, 'middle': 274}
SCROLL = {'up': (0, -1), 'down': (0, 1), 'left': (1, -1), 'right': (1, 1)}  # (axis, sign)
CONTROL, SHIFT, V = 0xffe3, 0xffe1, ord('v')


def say(message):
    try:
        sys.stdout.write(json.dumps(message, ensure_ascii=False) + '\n')
        sys.stdout.flush()
    except OSError:
        pass  # the extension is gone; the session is still closed


class Lines:
    """The extension's messages on stdin. The end of stdin means the extension is gone."""

    def __init__(self):
        self.partial = b''
        self.ready = deque()

    def read(self):
        data = os.read(0, 65536)
        *complete, self.partial = (self.partial + data).split(b'\n')
        self.ready.extend(json.loads(line) for line in complete)
        return bool(data)

    def first(self):
        while not self.ready:
            if not self.read():
                return None
        return self.ready.popleft()


def fit(size):
    """The size of the picture of a screen of `size`."""
    scale = min(1.0, MAX_SIDE / max(size))
    return (max(1, round(size[0] * scale)), max(1, round(size[1] * scale)))


class Session:
    """One portal session: its start and end, the screen, the pointer and the keyboard."""

    def __init__(self, bus):
        self.bus = bus
        self.handle = None          # the portal session, while it is open
        self.restore_token = None   # as "Start" returned it
        self.started = False
        self.responses = {}
        self.node = None            # the screen's PipeWire node, and the descriptor to reach it
        self.pipewire = None
        self.announced = None       # the screen's size as the portal announces it (the scaled size)
        self.frame_size = None      # the screen's size in real pixels: what a picture of it is made from
        self.clipboard = None
        bus.subscribe('org.freedesktop.portal.Request', 'Response', None,
                      lambda path, arguments: self.responses.__setitem__(path, arguments))

    # The end

    def finish(self, reason, message=None, **more):
        """Reports the end, closes the portal session and exits. The report goes first: closing can take 2 s."""
        report = {'event': 'ended', 'reason': reason, **more}
        if message:
            report['message'] = message
        if self.restore_token and not self.started:
            report['restoreToken'] = self.restore_token
        say(report)
        handle, self.handle = self.handle, None
        if handle:
            try:
                self.bus.call(desktop.PORTAL, handle, 'org.freedesktop.portal.Session', 'Close', timeout=2)
            except GLib.Error:
                pass
        os._exit(0)  # also from inside a signal's callback

    def fail(self, message):
        desktop.wait(0.3)  # a close that is already on its way wins: the user's stop is never reported as a failure
        self.finish('failed', message)

    def on_closed(self):
        """The desktop closed the session: the screen locked, the desktop is ending, or the user pressed stop."""
        self.handle = None
        try:
            for _attempt in range(10):
                if desktop.screen_locked(self.bus) or not desktop.desktop_runs(self.bus):
                    break
                desktop.wait(0.1)
            if not desktop.desktop_runs(self.bus):
                self.finish('failed', 'the desktop session ended')
            self.finish('locked' if desktop.screen_locked(self.bus) else 'stopped')
        except GLib.Error as error:
            self.finish('failed', desktop.describe(error))

    # The start

    def request(self, interface, method, signature, values, options, seconds=5):
        """One portal request and its answer. Only "Start" waits long: that is the permission window."""
        options['handle_token'] = GLib.Variant('s', 'ab' + uuid.uuid4().hex)
        request = self.bus.portal(interface, method, signature, *values, options).unpack()[0]
        desktop.wait(seconds, lambda: request in self.responses)
        if request not in self.responses:
            try:
                self.bus.call(desktop.PORTAL, request, 'org.freedesktop.portal.Request', 'Close', timeout=2)
            except GLib.Error:
                pass
            if method != 'Start':
                self.fail(f'the desktop did not answer {method}')
            self.finish('locked' if desktop.screen_locked(self.bus) else 'noAnswer')
        code, results = self.responses.pop(request)
        if code == 1:
            self.finish('locked' if desktop.screen_locked(self.bus) else 'cancelled')
        if code:
            self.fail(f'the desktop answered {method} with an error')
        return results

    def open(self, token, prompt_seconds):
        if desktop.screen_locked(self.bus):
            self.finish('locked')
        if token and not desktop.permission_exists(self.bus, token):
            self.finish('permissionGone')
        session_token = GLib.Variant('s', 'ab' + uuid.uuid4().hex)
        self.handle = self.request(desktop.REMOTE_DESKTOP, 'CreateSession', '(a{sv})', (),
                                   {'session_handle_token': session_token})['session_handle']
        # Handled once nothing else is waiting: on Cancel the desktop answers the request and then closes the
        # session, and the answer is what happened.
        self.bus.subscribe('org.freedesktop.portal.Session', 'Closed', self.handle,
                           lambda *_: GLib.idle_add(self.on_closed))
        self.clipboard = Clipboard(self.bus, self.handle, self.fail)
        devices = {'types': GLib.Variant('u', KEYBOARD_AND_POINTER), 'persist_mode': GLib.Variant('u', UNTIL_REVOKED)}
        if token:
            devices['restore_token'] = GLib.Variant('s', token)
        self.request(desktop.REMOTE_DESKTOP, 'SelectDevices', '(oa{sv})', (self.handle,), devices)
        self.request(desktop.SCREEN_CAST, 'SelectSources', '(oa{sv})', (self.handle,),
                     {'types': GLib.Variant('u', MONITOR), 'cursor_mode': GLib.Variant('u', CURSOR_IN_PICTURE)})
        self.bus.portal(desktop.CLIPBOARD, 'RequestClipboard', '(oa{sv})', self.handle, {})
        result = self.request(desktop.REMOTE_DESKTOP, 'Start', '(osa{sv})', (self.handle, ''), {}, prompt_seconds)
        self.restore_token = result.get('restore_token')
        # With the shared screen gone, GNOME empties the stored permission without a window: it never works again.
        if not result.get('streams'):
            self.finish('screenGone')
        granted = (('interaction', result.get('devices', 0) & KEYBOARD_AND_POINTER == KEYBOARD_AND_POINTER),
                   ('clipboard', result.get('clipboard_enabled', False)),
                   ('remember', bool(self.restore_token)))
        turn_on = [name for name, on in granted if not on]
        if turn_on:
            self.finish('incomplete', turnOn=turn_on)
        self.node, properties = result['streams'][0]
        self.announced = self.frame_size = tuple(properties['size'])
        self.pipewire = self.bus.portal_descriptor(desktop.SCREEN_CAST, 'OpenPipeWireRemote', '(oa{sv})',
                                                   self.handle, {})
        self.warm_up()
        self.frame_size = self.frame()[1]
        say({'event': 'started', 'restoreToken': self.restore_token})
        self.started = True

    def warm_up(self):
        # GNOME creates the pointer and the keyboard with their first event, and that event is lost: so a small
        # move and a tap of Shift come first.
        width, height = self.announced
        self.move(width / 2 - 1, height / 2)
        self.press([SHIFT])
        desktop.wait(0.4)
        self.move(width / 2, height / 2)
        desktop.wait(0.1)

    # The screen

    def frame(self):
        """The screen as it is now: (sample, (width, height))."""
        # pipewiresrc works on a copy of its own and leaves the one it is given open.
        descriptor = os.dup(self.pipewire)
        pipeline = None
        try:
            pipeline = Gst.parse_launch(
                f'pipewiresrc fd={descriptor} path={self.node} always-copy=true num-buffers=1 ! videoconvert '
                '! video/x-raw,format=RGB ! fakesink name=sink enable-last-sample=true sync=false')
            pipeline.set_state(Gst.State.PLAYING)
            ending = Gst.MessageType.EOS | Gst.MessageType.ERROR
            message = pipeline.get_bus().timed_pop_filtered(1 * Gst.SECOND, ending)
            if message is None:
                # A screen on which nothing moves may send nothing to a new reader: move the pointer a pixel and back.
                self.nudge()
                message = pipeline.get_bus().timed_pop_filtered(4 * Gst.SECOND, ending)
            sample = pipeline.get_by_name('sink').get_property('last-sample')
        finally:
            if pipeline:
                pipeline.set_state(Gst.State.NULL)
            os.close(descriptor)
        if not sample:
            why = message.parse_error()[0].message if message and message.type == Gst.MessageType.ERROR else None
            raise desktop.DesktopError(f'no picture of the screen arrived{f": {why}" if why else ""}')
        shape = sample.get_caps().get_structure(0)
        return sample, (shape.get_value('width'), shape.get_value('height'))

    def view(self, path):
        sample, size = self.frame()
        self.frame_size = size
        data = sample.get_buffer()
        pixels = GLib.Bytes.new(data.extract_dup(0, data.get_size()))
        stride = (size[0] * 3 + 3) // 4 * 4
        picture = GdkPixbuf.Pixbuf.new_from_bytes(pixels, GdkPixbuf.Colorspace.RGB, False, 8, size[0], size[1], stride)
        width, height = fit(size)
        if (width, height) != size:
            picture = picture.scale_simple(width, height, GdkPixbuf.InterpType.BILINEAR)
        picture.savev(path, 'png', [], [])
        return {'width': width, 'height': height}

    # The pointer and the keyboard

    def notify(self, method, signature, *args):
        self.bus.portal(desktop.REMOTE_DESKTOP, method, signature, self.handle, {}, *args)

    def move(self, x, y):
        # The portal refuses absolute positions beyond the announced (scaled) size although it takes real pixels:
        # the rest of the way is a relative motion, which is in scaled units.
        ax, ay = min(x, self.announced[0] - 1), min(y, self.announced[1] - 1)
        self.notify('NotifyPointerMotionAbsolute', '(oa{sv}udd)', self.node, float(ax), float(ay))
        if (ax, ay) != (x, y):
            scale = self.frame_size[0] / self.announced[0]
            self.notify('NotifyPointerMotion', '(oa{sv}dd)', (x - ax) / scale, (y - ay) / scale)

    def nudge(self):
        self.notify('NotifyPointerMotion', '(oa{sv}dd)', 1.0, 0.0)
        desktop.wait(0.05)
        self.notify('NotifyPointerMotion', '(oa{sv}dd)', -1.0, 0.0)

    def button(self, code, pressed):
        self.notify('NotifyPointerButton', '(oa{sv}iu)', code, pressed)

    def press(self, keysyms):
        """Presses the keys in order and releases them in reverse, as a hand does."""
        for keysym in keysyms:
            self.notify('NotifyKeyboardKeysym', '(oa{sv}iu)', keysym, 1)
        for keysym in reversed(keysyms):
            self.notify('NotifyKeyboardKeysym', '(oa{sv}iu)', keysym, 0)

    # The actions

    def require_same_screen(self):
        """Before an action sends anything: the shared screen is still there, at the size positions are mapped with."""
        # GNOME ends the stream of a screen that goes or changes but keeps the session. The portal still takes moves on
        # the ended stream, and buttons and keys name no screen, so they would act on another screen or place.
        try:
            size = self.frame()[1]
        except desktop.DesktopError:
            size = None
        if size != self.frame_size:
            self.fail('The shared screen changed or is gone, so nothing was sent. Look at the desktop again.')

    def position(self, x, y):
        """A position in a picture's pixels as the screen's own."""
        width, height = fit(self.frame_size)
        if not (0 <= x < width and 0 <= y < height):
            raise desktop.Refused('outside_picture', f'({x}, {y}) is outside the picture, which is {width}×{height} '
                                  'pixels. Look at the desktop again and use a position inside the picture.')
        return (x * self.frame_size[0] / width, y * self.frame_size[1] / height)

    def click(self, action):
        x, y = self.position(action['x'], action['y'])
        # A move to where the pointer already is sends nothing: come from a pixel beside it.
        self.move(x - 1 if x >= 1 else x + 1, y)
        desktop.wait(0.03)
        self.move(x, y)
        desktop.wait(0.05)
        button = BUTTONS[action['button']]
        for _click in range(action['count']):
            self.button(button, 1)
            desktop.wait(0.02)
            self.button(button, 0)
            desktop.wait(0.05)

    def drag(self, action):
        start = self.position(action['x'], action['y'])
        end = self.position(action['toX'], action['toY'])
        self.move(*start)
        desktop.wait(0.05)
        self.button(BUTTONS['left'], 1)
        desktop.wait(0.1)
        for step in range(1, 11):
            self.move(*(a + (b - a) * step / 10 for a, b in zip(start, end)))
            desktop.wait(0.02)
        desktop.wait(0.1)
        self.button(BUTTONS['left'], 0)

    def scroll(self, action):
        self.move(*self.position(action['x'], action['y']))
        desktop.wait(0.05)
        axis, sign = SCROLL[action['direction']]
        self.notify('NotifyPointerAxisDiscrete', '(oa{sv}ui)', axis, sign * action['steps'])

    def type_text(self, action):
        keys = [CONTROL, SHIFT, V] if action['terminal'] else [CONTROL, V]
        self.clipboard.paste(action['text'], lambda: self.press(keys))

    def act(self, action):
        do = {'click': self.click, 'drag': self.drag, 'scroll': self.scroll, 'type': self.type_text,
              'keys': lambda keys: self.press(keys['keysyms'])}
        self.require_same_screen()
        do[action['type']](action)
        desktop.wait(0.3)  # for the screen to react
        return {}


def handle(session, command):
    if command['do'] == 'end':
        session.finish('ended')
    try:
        answer = session.view(command['path']) if command['do'] == 'view' else session.act(command['action'])
        say({'id': command['id'], 'ok': True, **answer})
    except desktop.Refused as refusal:
        say({'id': command['id'], 'refused': refusal.reason, 'message': str(refusal)})


def run_session(job, lines):
    global GLib, Gst, GdkPixbuf
    session = None
    try:
        GLib, Gst, GdkPixbuf = desktop.load_gi()
        bus = desktop.Bus()
        bus.register(job['appId'])  # first: before anything else is asked of the portal on this connection
        session = Session(bus)

        def on_stdin(*_):
            if not lines.read():
                session.finish('ended')
            return True

        # Watched from the start: an extension that goes away also ends an open permission window.
        GLib.io_add_watch(0, GLib.PRIORITY_DEFAULT, GLib.IOCondition.IN | GLib.IOCondition.HUP, on_stdin)
        session.open(job['restoreToken'], job['promptSeconds'])
        while True:
            while lines.ready:
                handle(session, lines.ready.popleft())
            GLib.MainContext.default().iteration(True)
    except Exception as error:  # noqa: BLE001 - every failure is reported as the session's end
        if session is None:
            message = str(error) if isinstance(error, desktop.DesktopError) else f'the session program could not start: {error}'
            say({'event': 'ended', 'reason': 'failed', 'message': message})
        else:
            session.fail(desktop.describe(error))


def main():
    os.umask(0o077)  # pictures are for the user alone
    sys.stdout.reconfigure(encoding='utf-8')
    lines = Lines()
    job = lines.first()
    if job is None:
        return
    if job['do'] == 'check':
        say(desktop.check())
    elif job['do'] == 'forget':
        say(desktop.forget(job['restoreToken']))
    else:
        run_session(job, lines)


if __name__ == '__main__':
    main()
