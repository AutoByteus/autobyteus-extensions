---
name: desktop-control
description: See and operate the user's own screen on Linux with Wayland with the desktop tools (look, click, drag, scroll, type, press keys). Use it when a task needs the desktop the user is looking at.
---

# The user's own screen

The desktop tools see and operate the screen of this computer, the one the user is looking at: not a browser tab, and not a computer you created. They need the user's permission.

**Look, act, look.** `view_desktop` takes a picture of the whole screen: open the file at its `path`. Act with `click_on_desktop`, `drag_on_desktop`, `scroll_on_desktop`, `type_on_desktop` or `press_keys_on_desktop`, in pixels of that picture (if your runtime shows it smaller than its `width`, scale your point up by that factor). Then look again to see what changed.

**Typing** pastes plain text into the focused field (`terminal: true` in a terminal); there is no formatted pasting. In a file chooser press `ctrl+l`, type the absolute path, press `enter`, and look.

**When a tool is refused,** tell the user its message and do what it says. After a message that the user stopped Desktop Control, do nothing on the desktop until they say they pressed Resume. Do not retry, and do not reach the desktop another way.

**The permission window is the user's.** Never click or type into a window of the desktop that asks to share the screen or to allow remote control.

**No secrets by typing.** Never type a password or another secret: ask the user to type it.

**Without these tools** you cannot use the user's screen: say so. An agent gets them when Desktop Control is ticked under Extensions on the agent.
