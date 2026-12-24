"""The session program's ground: PyGObject, the session bus, what the desktop can be asked without a session,
and the two jobs that open none ("check" and "forget"; the messages are in desktop_session.py)."""
import locale
import re
import time
import traceback

# `gi` (PyGObject) is loaded by load_gi(), never at import: "check" has to report it when it is missing.
Gio = GLib = Gst = GdkPixbuf = None

PORTAL = 'org.freedesktop.portal.Desktop'
PORTAL_PATH = '/org/freedesktop/portal/desktop'
REMOTE_DESKTOP = 'org.freedesktop.portal.RemoteDesktop'
SCREEN_CAST = 'org.freedesktop.portal.ScreenCast'
CLIPBOARD = 'org.freedesktop.portal.Clipboard'
REGISTRY = 'org.freedesktop.host.portal.Registry'  # portal 1.19.4 and newer
STORE = ('org.freedesktop.impl.portal.PermissionStore', '/org/freedesktop/impl/portal/PermissionStore',
         'org.freedesktop.impl.portal.PermissionStore')
PROMPT_WORDS = {'interaction': 'Allow Remote _Interaction', 'clipboard': 'Allow _Clipboard Access',
                'remember': '_Remember This Selection', 'share': '_Share', 'cancel': '_Cancel'}
BINDINGS = ['python3-gi', 'gir1.2-gstreamer-1.0', 'gstreamer1.0-pipewire', 'gstreamer1.0-plugins-base',
            'gir1.2-gdkpixbuf-2.0']


class DesktopError(Exception):
    """A failure whose text is this program's own, so it can be shown and logged."""


class Refused(Exception):
    """An action that was not done; the session goes on."""

    def __init__(self, reason, message):
        super().__init__(message)
        self.reason = reason


def describe(error):
    """What went wrong, without anything that was typed or remembered."""
    if isinstance(error, DesktopError) or (GLib and isinstance(error, GLib.Error)):
        return str(error)
    line = traceback.extract_tb(error.__traceback__)[-1].lineno
    return f'{type(error).__name__} at line {line} of the session program'


def load_gi():
    global Gio, GLib, Gst, GdkPixbuf
    import gi
    gi.require_version('Gst', '1.0')
    gi.require_version('GdkPixbuf', '2.0')
    from gi.repository import Gio, GLib, Gst, GdkPixbuf
    Gst.init(None)
    return GLib, Gst, GdkPixbuf


class Bus:
    def __init__(self):
        self.connection = Gio.bus_get_sync(Gio.BusType.SESSION, None)

    def call(self, name, path, interface, method, signature=None, args=(), timeout=5):
        parameters = GLib.Variant(signature, args) if signature else None
        return self.connection.call_sync(name, path, interface, method, parameters, None,
                                         Gio.DBusCallFlags.NONE, int(timeout * 1000), None)

    def portal(self, interface, method, signature, *args):
        return self.call(PORTAL, PORTAL_PATH, interface, method, signature, args)

    def register(self, app_id):
        """Names this program to the portal, which then keeps the permission under that name, whatever started
        the program. It has to be the connection's first portal call, and the app file of that name has to be there."""
        try:
            self.portal(REGISTRY, 'Register', '(sa{sv})', app_id, {})
        except GLib.Error:
            raise DesktopError('the desktop did not accept the name of this program') from None

    def portal_descriptor(self, interface, method, signature, *args):
        """A portal call that answers with a file descriptor."""
        reply, descriptors = self.connection.call_with_unix_fd_list_sync(
            PORTAL, PORTAL_PATH, interface, method, GLib.Variant(signature, args), None,
            Gio.DBusCallFlags.NONE, 5000, None, None)
        return descriptors.get(reply.unpack()[0])

    def subscribe(self, interface, member, path, callback):
        """`callback(object_path, arguments)` for each such signal of the portal."""
        def on_signal(_connection, _sender, object_path, _interface, _member, parameters):
            callback(object_path, parameters.unpack())
        self.connection.signal_subscribe(PORTAL, interface, member, path, None, Gio.DBusSignalFlags.NONE, on_signal)


def wait(seconds, until=lambda: False):
    """Lets the desktop's signals arrive for up to `seconds`, or until `until` is true."""
    context = GLib.MainContext.default()
    end = time.monotonic() + seconds
    while time.monotonic() < end and not until():
        if not context.iteration(False):
            time.sleep(0.005)
    return until()


def screen_locked(bus):
    # The lock service may have to be started by this question; an unanswered lock would look like the user's stop.
    try:
        return bus.call('org.gnome.ScreenSaver', '/org/gnome/ScreenSaver', 'org.gnome.ScreenSaver', 'GetActive',
                        timeout=2).unpack()[0]
    except GLib.Error:
        return False


def desktop_runs(bus):
    return bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner', '(s)',
                    ('org.gnome.Shell',), timeout=2).unpack()[0]


def not_found(error):
    return 'NotFound' in (Gio.DBusError.get_remote_error(error) or '')


def permission_exists(bus, token):
    """Whether the desktop's permission store still holds the token. It opens no window."""
    try:
        bus.call(*STORE, 'Lookup', '(ss)', ('remote-desktop', token), timeout=2)
        return True
    except GLib.Error as error:
        if not_found(error):
            return False
        raise DesktopError("the desktop's permission store could not be read") from None


def forget(token):
    """Deletes the permission from the desktop's permission store."""
    try:
        load_gi()
        Bus().call(*STORE, 'Delete', '(ss)', ('remote-desktop', token), timeout=2)
    except Exception as error:  # noqa: BLE001 - whatever it is, the extension has to hear that nothing was deleted
        if not (GLib and isinstance(error, GLib.Error) and not_found(error)):
            return {'done': False, 'message': "the desktop's permission store did not delete the entry"}
    return {'done': True}


def plain_label(label):
    return re.sub(r'\s*\(_\w\)', '', label).replace('_', '')


def prompt_words():
    """The permission window's own labels, in the system's language."""
    try:
        locale.setlocale(locale.LC_ALL, '')
    except locale.Error:
        pass
    return {name: plain_label(locale.dgettext('xdg-desktop-portal-gnome', text)) for name, text in PROMPT_WORDS.items()}


def check():
    """Whether this desktop can be controlled and what is missing. It opens no window."""
    answer = {'supported': True, 'missing': [], 'words': prompt_words()}
    missing = answer['missing']
    try:
        import gi
        from gi.repository import Gio, GLib
    except ImportError:
        missing.extend(BINDINGS)
        return answer
    try:
        gi.require_version('Gst', '1.0')
        from gi.repository import Gst
        Gst.init(None)
        for element, package in (('pipewiresrc', 'gstreamer1.0-pipewire'), ('videoconvert', 'gstreamer1.0-plugins-base')):
            if Gst.ElementFactory.find(element) is None:
                missing.append(package)
    except (ImportError, ValueError):
        missing.append('gir1.2-gstreamer-1.0')
    try:
        gi.require_version('GdkPixbuf', '2.0')
        from gi.repository import GdkPixbuf  # noqa: F401 - only whether it is there
    except (ImportError, ValueError):
        missing.append('gir1.2-gdkpixbuf-2.0')

    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)

    def version(interface):
        try:
            return bus.call_sync(PORTAL, PORTAL_PATH, 'org.freedesktop.DBus.Properties', 'Get',
                                 GLib.Variant('(ss)', (interface, 'version')), None, Gio.DBusCallFlags.NONE, 5000,
                                 None).unpack()[0]
        except GLib.Error:
            return None

    remote_desktop = version(REMOTE_DESKTOP)
    if remote_desktop is None:
        missing.append('xdg-desktop-portal-gnome')
    elif remote_desktop < 2 or version(CLIPBOARD) is None or version(REGISTRY) is None:
        answer['supported'] = False  # the desktop is too old
    return answer
