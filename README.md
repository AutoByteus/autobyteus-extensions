# AutoByteus Extensions

AutoByteus's extensions: optional capabilities a node installs from Settings → Extensions. This repository holds every
extension's package (one folder per extension) and the catalog AutoByteus trusts. AutoByteus installs only the
extensions this catalog lists, signed with AutoByteus's catalog key (the extension contract, versions 1 to 9:
AutoByteus's `autobyteus-server-ts/docs/modules/extensions.md`).

Rule for every extension: anything valuable lives in the program it downloads or a service AutoByteus runs, never in
the package here, which is readable on every computer that installs it.

## Layout

```
<id>/extension.json     its description (contract §1); from contract version 8 also the tools it gives agents
<id>/server/index.mjs   its server part, one self-contained ES module, Node built-ins only (§4)
<id>/server/*           from contract version 7, more program files that index.mjs starts
<id>/skills/<name>/     from contract version 8, a skill it gives agents: SKILL.md, named as its folder, and its files
<id>/ui/index.html      its page; may load classic scripts, stylesheets and images next to it in ui/ (§2, §5)
catalog.json            the catalog: each entry is an extension.json plus packageUrl and sha256 (§3)
catalog-public-key.pem  the public half of the catalog signing key (the one AutoByteus builds in)
scripts/                pack, check-catalog, sign-catalog
```

| Extension | Offered on | What it downloads |
| --- | --- | --- |
| `voice-input` | every node | nothing on install; Built-in prepares the transcription server (runtime 0.4.1 in Voice Input 2.0.2) and speech model once |
| Tailscale (`private-network-tailscale`) | every node | the AutoByteus Tailscale program (pinned 0.2.0, `AutoByteus/autobyteus-tailscale`): this node joins the owner's tailnet as a machine of its own; `provides: "private-network"` |
| Your VPN (`private-network-own-vpn`) | every node not in a container | nothing: it uses the VPN this computer is already on (WireGuard, OpenVPN, …); `provides: "private-network"`, `networkKind: "routed"`, contract version 2 |
| AutoByteus VPN (`private-network-autobyteus`) | every node | the AutoByteus VPN program (pinned 0.2.0, `AutoByteus/autobyteus-tailscale`, tag `vpn-v0.2.0`): the owner's own VPN, its server or a computer that joined it; `provides: "private-network"`, `ownerRun`, contract version 9 |
| Computer Engine (`computer-engine`) | nodes outside containers on Apple silicon Macs or Linux x86_64 | about 1 GB on Mac or 0.90 GiB on Linux, each file pinned by SHA-256: Lima 2.3.1, the Ubuntu 26.04 cloud image, Docker Engine and CLI 29.10.2; about 4 GB of disk after Install, growing with computers' images to 100 GB at most, freed by Remove; `provides: "computer-engine"`; five agent tools and a skill, contract version 10 |
| Shared File System (`shared-file-system`) | Macs and Linux computers not in a container | the AutoByteus file server (pinned 0.3.0, `AutoByteus/autobyteus-file-server`); `provides: "shared-file-system"`, contract version 5 |
| Desktop Control (`desktop-control`) | nodes outside containers on Linux x64 whose user's desktop is GNOME 48 or newer with Wayland | nothing: it uses what a standard Ubuntu desktop has and names a missing package; six agent tools and a skill, contract version 8 |

### Voice Input

Choose a transcription provider on each node. Built-in runs on macOS, Linux x64 and Windows x64.
Other server works on every platform, including Linux ARM64. Enter the base URL, a key if required and
the model name for services that need it. Recordings go to that address; HTTPS is required outside
loopback and private networks. Use only a trusted LAN or encrypted private network with plain HTTP.

**Auto (detects the language)** leaves language detection to the transcription server. Voice Input
omits the `language` field for Auto and sends `en` for English or `zh` for Chinese. Updating from 2.0.x
keeps your provider, language and sharing settings. If a local runtime is installed and the pin changes,
Update fetches the new runtime and prepares its dependencies before activating the new package. It
keeps the existing transcription model. A node without a local runtime does not download one on Update.
Update the computer hosting Built-in even if your phone connects through a different node.

The server part sends mono 16 kHz WAV by multipart POST to /v1/audio/transcriptions. GET /v1/models
checks reachability and authorization, not whether a particular model will work. There is no automatic
provider switch. Keys stay in the node's private settings file. Only the owner can reveal them. Built-in
listens only on loopback unless shared. Sharing creates a key required even locally. A new key invalidates
the old one; turning sharing off forgets both port and key. Changing to Other server keeps the download
but stops the server. Remove deletes settings and downloaded files.

Updating from 1.0.0 preserves language and selects Built-in with sharing off. Preparation can install new
dependencies when the runtime's requirements change. For development, point
`AUTOBYTEUS_VOICE_INPUT_MANIFEST_URL` at a manifest matching `VERSION` in `voice-input/server/index.mjs`.
The archive checksum is still checked.

### Your VPN (`private-network-own-vpn`): a routed network provider

Contract version 2 (autobyteus-736): `networkKind: "routed"` says the provider uses the computer's own VPN, and
`needsHostNetwork: true` says a node in a container cannot use it. An older AutoByteus shows "Needs a newer AutoByteus".
AutoByteus core owns the VPN facts (it reads the interfaces and routes and gives the part `ctx.hostNetwork.vpns()`) and
does admission, discovery and addressing itself; the part only keeps the owner's choice in `choice.json` (by the VPN's
network, or by its address when the VPN does not say its network) and answers `status`, `useNetwork` and `stopUsing`.
Its page shows the facts, the other connected VPNs and Stop using. `scripts/lib/extension-package.mjs` checks that
`networkKind` and `needsHostNetwork` come only with contract version 2 (and `networkKind` only with the private-network
role), and the catalog check compares `provides`, `networkKind` and `needsHostNetwork` with the package.

### Tailscale (`private-network-tailscale`): the program pin and the developer override

`private-network-tailscale/server/index.mjs` pins the program release `v0.2.0` with each platform's archive SHA-256
(`PROGRAM_SHA256`). The values are the released program's checksums, copied from the release's `SHA256SUMS`; an
install downloads its platform's archive from the release and checks it against its pin. A pin that is not a SHA-256
(a placeholder) makes every install refuse with "The network program 0.2.0 is not released yet…" before downloading
anything. A package is never released with a placeholder; the tests prove both: each pin is a SHA-256, and a placeholder
refuses.

The extension's id was `private-network` up to 1.0.0 (autobyteus-737). AutoByteus moves an installed `private-network`
to `private-network-tailscale` when it starts (folder, on/off state and membership kept); the 1.1.0 update then
replaces the program `autobyteus-network` 0.1.0 with `autobyteus-tailscale` 0.2.0 and keeps `state/`.

An extension developer running their own program build sets `AUTOBYTEUS_TAILSCALE_PROGRAM_URL` in the node's
environment, read at each install: a folder (an `http(s)` URL or a local path) holding the program's archives and their
`SHA256SUMS`, the release's own layout. The archive for the node's platform is taken from `SHA256SUMS` and checked
against it. Like the catalog overrides, this is no way around AutoByteus's signing: whoever sets the node's environment
already controls that computer.

### AutoByteus VPN (`private-network-autobyteus`): the owner's own network

Contract version 6 (autobyteus-945): `ownerRun: true` says the owner makes this network himself, on the extension's
page: one computer is its server, the others join it with a code, and phones connect with the WireGuard app. The part
runs `autobyteus-vpn` (WireGuard in userspace, no administrator password) with its state in `ctx.dir/state`, tells it
what the node knows about the computer (at its start, every minute, and before a code or an address is saved), writes
the card's lines and dialog texts, and passes the page's and the node's actions to the program. It keeps only
`last-known.json` (role, server name, device names) for the card while off; it never reads the program's state and
never logs a code, key, file or password. `scripts/lib/extension-package.mjs` checks that `ownerRun` comes only with
contract version 6 and the private-network role.
In the Windows app, whose node runs in WSL where other devices usually cannot reach it (`host().inWindowsApp`), the
program answers `canStart: false`: the page offers Join only and says where to start the VPN instead.

`PROGRAM_SHA256` in `private-network-autobyteus/server/index.mjs` holds placeholders until the program is released, so
every install refuses with "The network program 0.1.0 is not released yet…" before downloading anything. An extension
developer running their own program build sets `AUTOBYTEUS_VPN_PROGRAM_URL` in the node's environment, read at each
install: a folder (an `http(s)` URL or a local path) holding the program's archives and their `SHA256SUMS`, the
release's own layout. The archive is checked against `SHA256SUMS`.

Tailscale and Your VPN say `needsSetup` in `status` since 1.2.0 and 1.1.0 (contract 6): the card
then reads "Not set up". An older AutoByteus ignores it.

### Computer Engine (`computer-engine`): the virtual machine for your computers and your agents' computers

Contract version 10 (autobyteus-961): an agent that has Computer Engine ticked under Extensions gets its five tools
(`create_computer`, `run_in_computer`, `stop_computer`, `destroy_computer`, `list_computers`, declared in
`extension.json`, handled by the server part) and its skill, `skills/autobyteus-computers/`. An application's agent
that names `computer-engine` in its `extensionIds` gets them too, which no other extension's tools do. AutoByteus still
manages the computers: the handlers check the arguments the declaration cannot describe and ask `ctx.computers`. An
older AutoByteus shows "Needs a newer AutoByteus". Version 1.0.0 (contract version 4) brought agents nothing, since
AutoByteus itself held the tools; an AutoByteus with contract version 10 holds none, so 1.0.0 gives agents nothing
there until it is updated.

The role `computer-engine` (contract version 4, autobyteus-808): its `start` gets the folders the node lists, each
with its `mountPoint` (version 3, autobyteus-770, sent the broad roots without one and is no longer accepted for this
role). AutoByteus core starts the engine with the first computer (`start { hostFolders }`, answered with the engine's `dockerCommand`, `dockerHost` and `dockerConfig`) and stops
it after the last (`stop {}`). The part runs Lima with
rootful Docker Engine inside: the machine in `ctx.shortDir` (`LIMA_HOME`, the instance `c`: its sockets must stay under
104 bytes on macOS and 108 on Linux after resolving symlinks; checked before downloads), everything else in `ctx.dir`
(`HOME` too), so nothing lands in `~/.lima`; its Docker
CLI uses its own config folder, never the user's `~/.docker`. `computer-engine/server/index.mjs` pins every file it
downloads (`BUILDS[platform].pins`: URL and SHA-256).

- Apple silicon Macs use vz and virtiofs. Install needs no administrator password.
- Linux x86_64 uses QEMU with KVM, SeaBIOS and 9p (`cache: mmap` per mount). It needs read/write access to
  `/dev/kvm`, `qemu-system-x86_64` 6.2 or newer, `qemu-img` and `ssh`. Install checks before downloading and
  explains how to add missing prerequisites, with at most one administrator command line for the user.
  The extension never runs that command. The distribution owns these packages; Remove leaves them installed.
  Linux checks again before a required boot, including an Update or a change of shares, and when reporting
  stopped status. A running machine can keep its existing shares if KVM access is lost.

Install downloads about 1 GB on Mac or 0.90 GiB on Linux and uses about 4 GB of disk. The first computer of each
kind downloads its own image (about 1.2 GB, or 2.3 GB with AutoByteus). The machine's disk can grow to 100 GB.

For Ubuntu 26.04, both the Mac and Linux VM descriptions set Lima's `param.internal_netplanOptional`
to the string `"true"`. This keeps the early network-online wait from blocking on an interface rename.
Networking and DHCP stay enabled. The engine still waits for the guest and Docker to answer.

The setup record (`engine.json`) identifies the installed programs and the machine's original image.
Install can clear the previous machine and set up a new one only if the record is missing or matches
the exact unreleased 770 format. That format has only one top-level field, `pins`. It contains exactly
`lima`, `image`, `engine` and `cli`, each a SHA-256 hash of 64 lowercase hexadecimal characters.

A missing top-level `image` field alone does not identify a 770 record. If the record is unreadable,
invalid JSON or an unrecognized format, Install, Update and Start refuse to proceed. Status reports the
same reason. The machine and its files stay intact. Restore a readable, valid record before retrying;
do not delete it.

First setup verifies four files on Mac or three on Linux, reusing verified cached copies. Linux uses one archive
for both Docker programs: only `docker/docker` is extracted on the host. First setup creates
and provisions the machine offline, stops it and writes the record. An update keeps the machine, disk
and image. It downloads only the programs whose pins changed or were marked `"replacing"` by an
interrupted update. With nothing to replace, it downloads nothing. Before replacing any program, the
engine marks those programs `"replacing"`; it writes the full record last. Every stamp write is a
temporary file renamed over `engine.json`, so a write cut short leaves the earlier stamp. Downloads of other pins are
deleted. A failed download leaves the prior stamp intact. A replacement interrupted before the final stamp leaves
every version "Not set up: update it again in Settings → Extensions." until a retry succeeds. For Docker Engine,
Update boots the same machine without shares, stops Docker, replaces its binaries, starts Docker, waits for it
to answer and stops the machine before committing the new hashes. `start` and `stop` run in call
order, except that a stop never waits behind a `start`: it cancels it (its `limactl` process group killed, the wait for
Docker ended) and stops the machine by force. The part's `stop(ctx)` (the node's stop, Off, Update, Remove) waits behind
no action: it cancels a `start`, joins and forces a `stop`, and otherwise is graceful for 3 s, then forced; always
within core's 5 s. An extension developer can set
`AUTOBYTEUS_COMPUTER_ENGINE_DOWNLOADS` in the node's environment: a folder holding the pinned files under their
platform's pinned file names, each still checked against its pin. `scripts/lib/extension-package.mjs` allows `provides:
"computer-engine"` only with contract version 4 or higher. Its page lists what it brought and their licences.

### Shared File System (`shared-file-system`): one folder on all the owner's computers

Contract version 5 (autobyteus-834). One computer shares one folder; the owner's other computers use it at the same
path, `/Volumes/autobyteus-files/<name>`, so agents on any of them work in the same files. The part gets `ctx.ownNodes`
(the owner's other computers: list, ask, open a stream), `ctx.shortDir` for its sockets and `ctx.sharesChanged`, and
answers the other computers through `fromOwnNode`; an older AutoByteus shows "Needs a newer AutoByteus".
`scripts/lib/extension-package.mjs` allows `provides: "shared-file-system"` only with contract version 5 or higher.

The files travel as NFS version 3 between programs on loopback: `autobyteus-file-server share` serves the folder on the
sharing computer, and `door` on each connecting computer is a loopback port that AutoByteus's stream joins to it. The
system's own NFS client mounts it. Nothing listens on a network for it. A whole disk, a system folder, a folder on a
network drive, a place of keys or passwords, and a folder that contains one are never shared (the program's `check`
decides). The page's sentences are in `ui/words.js`; the part answers codes and values.

**The one administrator step**, once on each computer, when it is first needed:

- macOS: the system's password window makes `/Volumes/autobyteus-files`, the user's and mode 555, so that nothing can be
  written where nothing is mounted. Mounting itself needs no administrator.
- Linux: the page shows one command. It makes that folder (root's), a root-owned helper
  `/usr/local/lib/autobyteus-files/helper` that makes entries and mounts only directly inside the folder, and
  `/etc/sudoers.d/autobyteus-files`, which lets that one user run that helper. The command checks the script by SHA-256
  before it runs it.

The node's records are `share.json` (the name, the folder, its disk and a secret, mode 0600) and `connections.json`.
Turn off unmounts and keeps them. Remove unmounts and deletes them; the files stay where they are, and so does the
one-time setup, with an empty, locked folder for each share that was connected then.

On a Mac a folder that `umount` did not take away (macOS can refuse AutoByteus that once its user chose "Don't Allow")
is unmounted by macOS's disk service (`diskutil unmount force`). For a few minutes macOS can then also refuse to remove
the empty folder and to mount there again. Disconnect and Dismiss end the connection all the same, and the folder goes at
a later start or is used again. A connection that waits for its mount says "Not allowed by macOS" and goes on by itself.

To undo the setup by hand, after Remove, with nothing shared or connected (`rmdir` refuses a folder that still holds
anything, so remove an empty folder a share left first):

```
sudo rm -r /Volumes/autobyteus-files/.skills && sudo rmdir /Volumes/autobyteus-files          # macOS and Linux
sudo rm /etc/sudoers.d/autobyteus-files && sudo rm -r /usr/local/lib/autobyteus-files        # Linux only
```

**Update, Turn off and Disconnect** end the mount on that computer. A run that was working in the folder there keeps
the old, dead folder, also after an Update, which shows no warning: stop that run and write to it again.

**Saves and changes.**

- A save is on the shared disk within a second. If the storage computer loses power, or the disk is pulled out without
  ejecting it, saves of the last second can be lost. Before you pull out the disk, stop sharing and eject it.
- A program gets the current text when it opens a file. When two computers change the same file at the same time, the
  last save wins, as with two programs on one computer. The list of a folder can show another computer's change up to
  about 3 seconds late.
- Letter case follows the shared disk. On a Mac's usual disk `Readme.txt` and `README.txt` are one file, also when a
  Linux computer makes them: the second save replaces the first.

**Other limits.** The app's file list does not refresh by itself for another computer's change. Programs that lock
between computers need lock files. A current Linux (seen on 7.0) can append to a read-only file it has not looked at;
saving over one is refused. SQLite's WAL mode does not work in the folder. macOS adds `._` files. A shared disk cannot
be ejected until sharing stops. After AutoByteus crashes on Linux, a program inside the folder can wait up to a minute.
A terminal opened before the folder is there must be opened again. Over the internet, git and many small files are
slow.

`PROGRAM_SHA256` in `shared-file-system/server/index.mjs` pins each platform's archive of the program release `v0.3.0`,
copied from that release's `SHA256SUMS`; an install refuses an archive that does not match. A developer's
own build: set `AUTOBYTEUS_FILE_SERVER_PROGRAM_URL` in the node's environment, read at each install, to a folder (an
`http(s)` URL or a local path) holding the archives and their `SHA256SUMS`, the release's own layout.

### Desktop Control (`desktop-control`): an agent sees and operates the user's desktop

Contract version 8: an agent that has Desktop Control ticked under Extensions gets its six tools (`view_desktop`,
`click_on_desktop`, `drag_on_desktop`, `scroll_on_desktop`, `type_on_desktop`, `press_keys_on_desktop`, declared in
`extension.json`, handled by the server part) and its skill, `skills/desktop-control/`. `needsThisComputer` keeps it
off nodes in containers. An older AutoByteus shows "Needs a newer AutoByteus". The part never downloads or installs
anything.

**Where it is offered.** From 2.0.1, `requires.desktop` names GNOME 48 or newer with Wayland: a node whose user's desktop
is another one, or that sees none (a server, SSH, the Windows app), lists it without Install and says why. An
AutoByteus that does not know `requires` lists and installs it as before. The declaration is what a node can tell before
Install; the part's own check stays, because it asks the very session it is about to use for the portals' versions, also
after Install, in another session and on an older AutoByteus. Change what the part checks and what is declared together
when another desktop is supported or a newer GNOME is needed. Version 1.0.0 (contract version 7, autobyteus-60) filled the role `desktop-control`, for which AutoByteus
itself held the tools; an AutoByteus with contract version 8 has no such role, so 1.0.0 gives agents nothing there
until it is updated.

`server/index.mjs` owns the permission, the one run that uses the desktop, the pictures, the tools and the page's
actions.
`server/desktop_session.py` (with `desktop_bus.py` and `desktop_clipboard.py`) is started with the system's
`/usr/bin/python3 -I -B` and speaks only the desktop's portals (RemoteDesktop, ScreenCast, Clipboard) and its
permission store; its header lists the messages between the two. It needs `python3-gi`, `gir1.2-gstreamer-1.0`,
`gstreamer1.0-pipewire`, `gstreamer1.0-plugins-base`, `gir1.2-gdkpixbuf-2.0` and `xdg-desktop-portal-gnome`; a standard
Ubuntu desktop has them. It also needs `xdg-desktop-portal` 1.19.4 or newer, the first with the app registry: an older
desktop, Ubuntu 24.04 among them, shows "not supported".

- **Permission.** The user answers GNOME's own window once. The part keeps the desktop's restore token in
  `ctx.dir/permission.json` (mode 0600). Forget permission and Remove delete it from the desktop's store too.
- **App id.** The desktop keeps the permission under an app id, which it would otherwise take from whatever started the
  node. The session program registers `com.autobyteus.DesktopControl` instead, so that a node started another way, or
  updated, does not have to ask again. The desktop accepts the id only while its app file is there, so the part writes
  `~/.local/share/applications/com.autobyteus.DesktopControl.desktop` (under `XDG_DATA_HOME` when that is set) before
  every session: its one file outside `ctx.dir`, hidden from the app menu and deleted on Remove. If it cannot be written
  or the id is refused, the call fails and the permission stays.
- **Use.** One run at a time. A session ends after 2 minutes without a call, and when the screen locks. The stop sign in
  GNOME's top bar and the card's Stop both stop control until the user presses Resume, also across restarts.
  Before an action sends anything, the shared screen is read once: if it has changed (size, scale, orientation) or is
  gone, nothing is sent and the agent is told to look again. The next look opens a new session, or says that the screen
  is no longer there.
- **What is kept.** Pictures are in `ctx.dir/pictures` (mode 0600), deleted after 24 hours and when the extension starts
  or stops. Typed text and the token are never logged.
- **Typing** pastes through the clipboard, which keeps any text exact on every keyboard layout, and puts the user's
  previous clipboard text back.

## Tests

`npm test` (Node 22, no dependencies): the Voice Input, Tailscale and Computer Engine server parts against scripted
programs (the Computer Engine's with test pins and a scripted `limactl` and `docker`, and its tools against a scripted
`ctx.computers`), the Your VPN
server part and page against a stand-in for core's host network, the Shared File System server part (two computers
joined in memory over real local sockets, with a scripted file server and system tools; nothing is mounted and no
password is asked), packing, the catalog check and signing.

The Computer Engine tests check setup and in-place update YAML for both platforms. Linux tests also
check the exact shares on start and after an access change. For the Mac setup and update files,
the AC-A5 test optionally runs `limactl validate` when `TEST_LIMACTL` points to the verified Lima
2.3.1 binary (absolute path). Validate Linux output separately with the pinned Linux parser.
Validation checks the description, not whether the VM boots or the guest has working networking.

`npm test` runs Desktop Control's server part against a scripted session program. Its session program is proved against
a real GNOME in a container, on request: see `TESTING.md`.

## Releasing

Nothing is released without the founder's word.

**Desktop Control 2.0.1** (`requires`; no new contract version): release the AutoByteus beta that reads `requires`,
then the package (`desktop-control-v2.0.1`), then its catalog entry, with `requires`, and the catalog. Released in
another order, an AutoByteus without the field offers it as 2.0.0 does.

**Desktop Control 2.0.0**: release the AutoByteus beta with extension contract version 8, then the package
(`desktop-control-v2.0.0`), then its catalog entry and the catalog, then the Computer Use Operator that ticks it
(`AutoByteus/autobyteus-agents`).

**Voice Input**: for 2.0.2, publish and verify runtime v0.4.1, then the pinned package, then
the AutoByteus beta with the Android recorder change, then the signed catalog. Verify Update from an
existing 2.0.x installation with Built-in prepared; the active server must report the new runtime.

For 2.0.1, release the package (`voice-input-v2.0.1`) and verify its archive and
checksum. Then obtain separate approval to update and publish the signed catalog. This label fix
requires no new runtime or app release.

For 2.0.0 the order was runtime v0.4.0 → package voice-input-v2.0.0 → AutoByteus with its
settings changes and published mobile privacy policy → catalog last.

**The Tailscale extension's order** (each step on the founder's word): release the program
(`AutoByteus/autobyteus-tailscale`, `v<version>`) → fill `PROGRAM_SHA256` in `private-network-tailscale/server/index.mjs`
from that release's `SHA256SUMS` → release the package (`private-network-tailscale-v<version>`) → its catalog entry
and the catalog. For 1.1.0 (the id change), the AutoByteus app that migrates the id is released first and the catalog
right after it (autobyteus-737, DEC-737-13). A package whose `PROGRAM_SHA256` still holds placeholders is never released.

**Your VPN's order** (each step on the founder's word): the AutoByteus app that reads contract version 2 (autobyteus-736)
is released first; then the package (`private-network-own-vpn-v1.0.0`), then its catalog entry: its `extension.json`
fields (`provides`, `networkKind` and `needsHostNetwork` included) plus `packageUrl` and `sha256` from that release.

**AutoByteus VPN's order** (each step on the founder's word): release the program
(`AutoByteus/autobyteus-tailscale`, tag `vpn-v0.2.0`; it does not touch that repository's `v…` releases) → fill
`PROGRAM_SHA256` in `private-network-autobyteus/server/index.mjs` from that release's `SHA256SUMS`, and let its test
require every pin → release the AutoByteus beta that reads contract version 9 → release the package
(`private-network-autobyteus-v<version>`) → its catalog entry (`ownerRun` included) and the catalog. A package whose
`PROGRAM_SHA256` still holds placeholders is never released. An extension developer running their own program build
sets `AUTOBYTEUS_VPN_PROGRAM_URL`, as for Tailscale above.

A phone is added on the extension's page (`ui/phone.js`): the program draws the WireGuard code, the server part tells
the node of it (`ctx.privateNetwork.phoneAdded`, contract version 9) before the page has it, and adds to the page's
answer whether AutoByteus on each phone is connected. No key is in any text that leaves the program.

**The Computer Engine's order** (each step on the founder's word): the AutoByteus app that reads its contract version
is released first (version 10 for 2.0.0, which manages the computers for the extension's tools); then the package
(`computer-engine-v<version>`), then its catalog entry: its `extension.json` fields (`provides` and `agentTools`
included) plus `packageUrl` and `sha256` from that release. For 2.0.0, then the Agent Package Creator that ticks it
(`AutoByteus/autobyteus-agents`).

**Shared File System's order** (each step on the founder's word): the AutoByteus app that reads contract version 5
(autobyteus-834) is released first; then the program (`AutoByteus/autobyteus-file-server`, `v0.3.0`; the repository
`autobyteus-nfs` is renamed with it) → fill `PROGRAM_SHA256` from that release's `SHA256SUMS` → release the package
(`shared-file-system-v1.0.0`) → its catalog entry and the catalog. A package whose `PROGRAM_SHA256` still holds
placeholders is never released.

**Desktop Control's order** (each step on the founder's word): the AutoByteus app that reads its contract version is
released first (version 8 for 2.0.0); then the package (`desktop-control-v<version>`), then its catalog entry: its
`extension.json` fields (`agentTools` and `requires` included) plus `packageUrl` and `sha256` from that release.

1. **A package.** Raise the version in `<id>/extension.json`, merge, then push the tag `<id>-v<version>` (for example
   `voice-input-v2.0.0`). The workflow *Release an extension* tests, packs and publishes `<id>-<version>.tar.gz` and
   its `.sha256` on that tag's release (never Latest). Nodes do not see it yet.
2. **The catalog.** Put the entry in `catalog.json`: the package's `extension.json` fields plus
   `packageUrl` (`https://github.com/AutoByteus/autobyteus-extensions/releases/download/<id>-v<version>/<id>-<version>.tar.gz`)
   and `sha256` (from the release's `.sha256`). Merge, then run *Release the catalog*: it checks each listed package
   (download, SHA-256, `extension.json` equal to the entry), signs `catalog.json` with the secret
   `EXTENSIONS_CATALOG_SIGNING_KEY` (checked against `catalog-public-key.pem`) and replaces the assets of the fixed
   release `catalog`. Every node sees the new list the next time its Extensions page opens.

`node scripts/check-catalog.mjs` runs the catalog check locally.

### The catalog signing key (once)

Created on 2026-11-26 (autobyteus-657) on the founder's Mac by the setup script he approved, run on his word: the
script wrote the Ed25519 private key straight into a protected local file and into the repository secret
`EXTENSIONS_CATALOG_SIGNING_KEY`, and never printed it; no agent opens, reads, copies or commits it. The private key
exists only as that secret and in the founder's own backup. Its public half is `catalog-public-key.pem`
(fingerprint `SHA256:75d4d2f80ed35374e7956d736aed66111e3eac76b911eb2367428a27dc64ad4c`); AutoByteus builds the same
key in (`EXTENSIONS_CATALOG_PUBLIC_KEY_PEM`). The workflow *Check the signing key* proves the secret still matches
`catalog-public-key.pem` (it signs and verifies, publishing nothing). Changing the key is a coordinated change with a
new app release, never a fix for a failed run.

### Developing against your own catalog

A node trusts another catalog when its environment sets `AUTOBYTEUS_EXTENSIONS_CATALOG_URL` (the catalog JSON; its
signature is the same URL with `.sig`) and `AUTOBYTEUS_EXTENSIONS_CATALOG_PUBLIC_KEY` (a PEM). Sign your catalog with
`scripts/sign-catalog.mjs` and your own key. Voice Input's server part also reads
`AUTOBYTEUS_VOICE_INPUT_MANIFEST_URL` to install another voice runtime build.
