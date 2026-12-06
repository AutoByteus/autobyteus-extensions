# AutoByteus Extensions

AutoByteus's extensions: optional capabilities a node installs from Settings → Extensions. This repository holds every
extension's package (one folder per extension) and the catalog AutoByteus trusts. AutoByteus installs only the
extensions this catalog lists, signed with AutoByteus's catalog key (the extension contract, version 1: AutoByteus's
`autobyteus-server-ts/docs/modules/extensions.md`).

Rule for every extension: anything valuable lives in the program it downloads or a service AutoByteus runs, never in
the package here, which is readable on every computer that installs it.

## Layout

```
<id>/extension.json     its description (contract §1)
<id>/server/index.mjs   its server part, one self-contained ES module, Node built-ins only (§4)
<id>/ui/index.html      its page; may load classic scripts, stylesheets and images next to it in ui/ (§2, §5)
catalog.json            the catalog: each entry is an extension.json plus packageUrl and sha256 (§3)
catalog-public-key.pem  the public half of the catalog signing key (the one AutoByteus builds in)
scripts/                pack, check-catalog, sign-catalog
```

| Extension | Offered on | What it downloads |
| --- | --- | --- |
| `voice-input` | the desktop app's own node | the voice runtime (pinned 0.3.2, `AutoByteus/autobyteus-voice-runtime`) and its speech model |
| Tailscale (`private-network-tailscale`) | every node | the AutoByteus Tailscale program (pinned 0.2.0, `AutoByteus/autobyteus-tailscale`): this node joins the owner's tailnet as a machine of its own; `provides: "private-network"` |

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

## Tests

`npm test` (Node 22, no dependencies): the Voice Input and Tailscale server parts against scripted programs, packing, the
catalog check and signing.

## Releasing

Nothing is released without the founder's word.

**The Tailscale extension's order** (each step on the founder's word): release the program
(`AutoByteus/autobyteus-tailscale`, `v<version>`) → fill `PROGRAM_SHA256` in `private-network-tailscale/server/index.mjs`
from that release's `SHA256SUMS` → release the package (`private-network-tailscale-v<version>`) → its catalog entry
and the catalog. For 1.1.0 (the id change), the AutoByteus app that migrates the id is released first and the catalog
right after it (autobyteus-737, DEC-737-13). A package whose `PROGRAM_SHA256` still holds placeholders is never released.

1. **A package.** Raise the version in `<id>/extension.json`, merge, then push the tag `<id>-v<version>` (for example
   `voice-input-v1.0.0`). The workflow *Release an extension* tests, packs and publishes `<id>-<version>.tar.gz` and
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
