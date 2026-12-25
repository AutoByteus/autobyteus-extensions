"""Test desktop only: a maximized window that logs what reaches it to /tmp/window.log."""
import json, time
import gi
gi.require_version('Gtk', '4.0'); gi.require_version('Gdk', '4.0')
from gi.repository import Gtk, Gdk, GLib


def log(**entry):
    with open('/tmp/window.log', 'a', encoding='utf-8') as out:
        out.write(json.dumps({'t': round(time.time(), 2), **entry}, ensure_ascii=False) + '\n')


def activate(app):
    window = Gtk.ApplicationWindow(application=app, title='TEST WINDOW')
    window.maximize()
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=20)
    window.set_child(box)

    button = Gtk.Button(label='BUTTON')
    button.set_size_request(300, 80)
    button.set_halign(Gtk.Align.CENTER)
    box.append(button)

    entry = Gtk.Entry()
    entry.set_halign(Gtk.Align.CENTER)
    entry.set_size_request(600, 50)
    entry.connect('changed', lambda widget: log(event='text', value=widget.get_text()))
    box.append(entry)

    pad = Gtk.Label(label='DRAG PAD')
    pad.set_size_request(800, 150)
    pad.set_halign(Gtk.Align.CENTER)
    box.append(pad)
    drag = Gtk.GestureDrag()
    drag.connect('drag-end', lambda g, dx, dy: log(event='drag', fx=g.get_start_point()[1], fy=g.get_start_point()[2], dx=dx, dy=dy))
    pad.add_controller(drag)

    scroller = Gtk.ScrolledWindow()
    scroller.set_vexpand(True)
    text = Gtk.Label(label='\n'.join(f'line {i} ' + 'wide ' * 120 for i in range(200)))
    scroller.set_child(text)
    box.append(scroller)
    scroller.get_vadjustment().connect('value-changed', lambda a: log(event='vscroll', value=a.get_value()))
    scroller.get_hadjustment().connect('value-changed', lambda a: log(event='hscroll', value=a.get_value()))

    # Every press anywhere, with its button and count, before the widgets take it.
    clicks = Gtk.GestureClick()
    clicks.set_button(0)
    clicks.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
    clicks.connect('pressed', lambda g, n, x, y: log(event='press', button=g.get_current_button(), count=n, x=round(x, 1), y=round(y, 1)))
    window.add_controller(clicks)

    keys = Gtk.EventControllerKey()
    keys.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)

    def pressed(_controller, keyval, _code, state):
        names = [n for n, m in (('ctrl', Gdk.ModifierType.CONTROL_MASK), ('shift', Gdk.ModifierType.SHIFT_MASK),
                                ('alt', Gdk.ModifierType.ALT_MASK), ('super', Gdk.ModifierType.SUPER_MASK)) if state & m]
        log(event='key', key=Gdk.keyval_name(keyval), mods=names)
        return False
    keys.connect('key-pressed', pressed)
    window.add_controller(keys)
    window.present()

    def bounds():
        for name, widget in (('button', button), ('entry', entry), ('pad', pad), ('scroller', scroller)):
            _ok, r = widget.compute_bounds(window)
            log(event='bounds', name=name, x=r.origin.x, y=r.origin.y, w=r.size.width, h=r.size.height)
        log(event='window', w=window.get_width(), h=window.get_height())
        return False
    GLib.timeout_add(1500, bounds)


application = Gtk.Application(application_id='test.desktopcontrol.window')
application.connect('activate', activate)
application.run()
