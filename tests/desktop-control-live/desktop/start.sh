#!/bin/bash
# The test user's own desktop, inside the container: a session bus, PipeWire and a headless GNOME Shell.
export XDG_RUNTIME_DIR=/run/user/1500 HOME=/home/tester XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=GNOME LIBGL_ALWAYS_SOFTWARE=1 NO_AT_BRIDGE=1
export DBUS_SESSION_BUS_ADDRESS=unix:path=$XDG_RUNTIME_DIR/bus
dbus-daemon --session --address=$DBUS_SESSION_BUS_ADDRESS --fork --nopidfile
gsettings set org.gnome.shell welcome-dialog-last-shown-version 99 2>/dev/null
pipewire >/tmp/pipewire.log 2>&1 &
sleep 1; wireplumber >/tmp/wireplumber.log 2>&1 &
# --unsafe-mode: the tests ask the Shell to do what its lock screen and its top bar do.
sleep 1; gnome-shell --headless --unsafe-mode --virtual-monitor "${MONITOR:-1280x800}" >/tmp/shell.log 2>&1 &
sleep 8
dbus-update-activation-environment WAYLAND_DISPLAY=wayland-0 XDG_CURRENT_DESKTOP XDG_SESSION_TYPE LIBGL_ALWAYS_SOFTWARE
gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell --method org.freedesktop.DBus.Properties.Set org.gnome.Shell OverviewActive '<false>' >/dev/null
touch /tmp/desktop-ready
sleep infinity
