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

## Fresh-start build
Changes to a package, tests, scripts, package.json or the release workflow
need a clean checkout of the commit. Follow `.github/workflows/release-extension.yml`:
`npm test`, then `node scripts/pack.mjs <id> --expect-version <version>`.
Check the archive and checksum under dist/. This is a local check, not a tag,
publication or catalog update. A macOS run does not cover Linux-only tests.

## Voice Input integration
Use a temporary data directory and home, the packaged part, an isolated node
with a test-signed catalog and, for unreleased bundles, the
`AUTOBYTEUS_VOICE_INPUT_MANIFEST_URL` override. Check the real bundle launcher,
not only a scripted worker. Use synthesized clips, test-only keys and a private
network. Inspect request metadata and outcome without printing keys, audio or
transcripts. Exercise a key change with an already configured client as well as
a new connection. Stop the part, verify listener shutdown and remove test data.
