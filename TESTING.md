# Testing extensions

## Setup and layers
Use Node 22 from the repository root. No dependency install is needed.
Run the changed extension's suite first, then its package checks. For example:

```sh
node --test --test-concurrency=1 tests/voice-input.test.mjs tests/pack-and-catalog.test.mjs
```

These exercise actual server parts against test programs and endpoints. They do
not prove a live runtime, a desktop window, or an upgrade by the node. Use
`npm test` for the complete suite. See README §Tests for the Linux and optional
Lima checks. Do not substitute a user's machine or Docker daemon for a scripted
program.

Tests never write out a package's own version. They read it from the package's `extension.json` or the packed
description, so raising a version changes no test.

Download first, then fake `setTimeout`. A download while it is faked leaves Node's HTTP client a timer it cannot
clear, which can later fail the whole test file after its tests ("Cannot destructure property 'socket' of
'parser.deref(...)'"). `tests/private-network-autobyteus.test.mjs` refuses it on every Node version; a new suite that
fakes timers and downloads takes the same guard.

## Desktop Control
`tests/desktop-control.test.mjs` runs the server part against a scripted session program. The session program itself
(`desktop-control/server/*.py`, the desktop's portals) is proved only by the live tests, on a Linux host with Docker:

```sh
node --test --test-concurrency=1 tests/desktop-control-live/live.test.mjs
```

Run them when a file under `desktop-control/server/` changes. The first run builds the image `desktop-control-live`
(about 1.6 GB, several minutes): a headless GNOME Shell on Wayland with its portals. The permission window the tests
answer is that desktop's own. The container's cgroups are writable (`--security-opt writable-cgroups=true`, tried with
Docker 29.8.1), so that a case can start the session program in a scope of its own, as a desktop or a service manager
does. After a change to its `Dockerfile`, remove the image (`docker image rm desktop-control-live`) so it is built
again.

A test never writes into the real applications folder: every part it makes gets `XDG_DATA_HOME` (the live tests also
show that folder to the test desktop as the test user's applications).

**Never run the session program, or a helper in `tests/desktop-control-live/desktop/`, on the host's desktop.** A shell
started from a desktop inherits its session bus, and the program would open a prompt on the user's screen.

Not covered: a real lock screen (a stand-in inhibits remote access, as GNOME's does), a real logout, a real screen
unplugged (a virtual one is pulled out), and whether the permission survives a real app update, log out or reboot (the
live tests only start the program in different scopes). The clicks on the permission window follow GNOME 50's layout;
a newer GNOME may need new coordinates in `test-desktop.mjs`.

## Fresh-start build
Changes to a package, tests, scripts, package.json or the release workflow
need a clean checkout of the commit. Follow `.github/workflows/release-extension.yml`:
`npm test`, then `node scripts/pack.mjs <id> --expect-version <version>`.
Check the archive and checksum under dist/. This is a local check, not a tag,
publication or catalog update. A macOS run does not cover Linux-only tests.

The release job takes the Node 22 that the runner holds (`node-version: 22`), which can be newer than the one here. Run this
build with that version (from nodejs.org, checked against its SHASUMS256.txt): a suite that passes on an older Node
can fail there.

## Voice Input integration
Use a temporary data directory and home, the packaged part, an isolated node
with a test-signed catalog and, for unreleased bundles, the
`AUTOBYTEUS_VOICE_INPUT_MANIFEST_URL` override. Check the real bundle launcher,
not only a scripted worker. Use synthesized clips, test-only keys and a private
network. Inspect request metadata and outcome without printing keys, audio or
transcripts. Exercise a key change with an already configured client as well as
a new connection. Stop the part, verify listener shutdown and remove test data.
