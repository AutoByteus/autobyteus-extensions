"""The clipboard of one portal session. Text is typed by pasting it, so that every character arrives on every
keyboard layout; the user's own clipboard text is put back afterwards (the messages are in desktop_session.py)."""
import os
import time

import desktop_bus as desktop

TEXT_TYPES = ['text/plain;charset=utf-8', 'text/plain', 'UTF8_STRING']


class Clipboard:
    def __init__(self, bus, session_handle, fail):
        """`fail(message)` ends the session: a broken hand-over of the text is not something to go on from."""
        self.bus = bus
        self.session_handle = session_handle
        self.fail = fail
        self.offered = []      # the clipboard's current types, and whether it is ours
        self.ours = False
        self.text = ''         # what we are offering
        self.restored = None   # the user's text that we put back last
        self.transfers = 0     # how often our text has been read
        bus.subscribe(desktop.CLIPBOARD, 'SelectionOwnerChanged', None, self.on_owner_changed)
        bus.subscribe(desktop.CLIPBOARD, 'SelectionTransfer', None, self.on_transfer)

    def paste(self, text, press_paste):
        """Puts `text` on the clipboard, presses the paste keys and puts the user's text back."""
        before = self.restored if self.ours else self.read()
        self.offer(text)
        desktop.wait(0.3)  # GNOME's clipboard keeper reads every new copy at once: that read is not the paste
        read_before_paste = self.transfers
        press_paste()
        taken = desktop.wait(2.0, lambda: self.transfers > read_before_paste)
        desktop.wait(0.2)
        self.offer(before or '')
        self.restored = before
        desktop.wait(0.3)
        if not taken:
            raise desktop.Refused('not_pasted', 'Nothing took the text: no text field has the focus. Click into the '
                                                'field first. In a terminal, set "terminal" to true.')

    def offer(self, text):
        self.text = text
        self.bus.portal(desktop.CLIPBOARD, 'SetSelection', '(oa{sv})', self.session_handle,
                        {'mime_types': desktop.GLib.Variant('as', TEXT_TYPES)})

    def on_owner_changed(self, _path, arguments):
        options = arguments[1]
        self.offered = options.get('mime_types', [])
        self.ours = options.get('session_is_owner', False)

    def on_transfer(self, _path, arguments):
        """Someone reads the clipboard while it is ours: give them the text."""
        try:
            serial = arguments[2]
            sink = self.bus.portal_descriptor(desktop.CLIPBOARD, 'SelectionWrite', '(ou)', self.session_handle, serial)
            data = memoryview(self.text.encode('utf-8', 'replace'))
            os.set_blocking(sink, False)
            end = time.monotonic() + 2
            while data and time.monotonic() < end:
                try:
                    data = data[os.write(sink, data):]
                except BlockingIOError:
                    time.sleep(0.005)
                except BrokenPipeError:
                    break
            os.close(sink)
            self.bus.portal(desktop.CLIPBOARD, 'SelectionWriteDone', '(oub)', self.session_handle, serial, not data)
            self.transfers += 1
        except Exception as error:  # noqa: BLE001 - a callback's exception would otherwise only be printed
            self.fail(desktop.describe(error))

    def read(self):
        """The clipboard's text, or None when it holds none."""
        mime = next((kind for kind in TEXT_TYPES if kind in self.offered), None)
        if not mime:
            return None
        source = self.bus.portal_descriptor(desktop.CLIPBOARD, 'SelectionRead', '(os)', self.session_handle, mime)
        os.set_blocking(source, False)
        data = bytearray()
        context = desktop.GLib.MainContext.default()
        end = time.monotonic() + 2
        whole = False
        while not whole and time.monotonic() < end:
            context.iteration(False)
            try:
                part = os.read(source, 65536)
            except BlockingIOError:
                time.sleep(0.005)
                continue
            data += part
            whole = not part
        os.close(source)
        return data.decode('utf-8', 'replace') if whole else None
