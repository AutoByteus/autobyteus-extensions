# Design

How this project is built and the design rules a change here follows. Read it
before designing a solution, architecture or refactor, and during
implementation and review. It holds what is specific to this project; general
design practice is not repeated here.

It holds what every future change here follows. One ticket's decisions and
evidence stay in that ticket's documents; a design case keeps only the lesson a
future design of the same shape needs.

## Architecture Overview

- **What this repository is:** AutoByteus's extensions, one folder per extension, plus the catalog AutoByteus trusts.
  The extension contract itself is AutoByteus's: `autobyteus-server-ts/docs/modules/extensions.md` in the AutoByteus
  repository (parts 1 to 5 are frozen across versions and grow only by optional fields). This repository builds on it
  and never changes it.
- **An extension folder** (`<id>/`) holds exactly what its package holds (`scripts/lib/extension-package.mjs`):
  - `extension.json`: its description (contract §1);
  - `server/index.mjs`: its server part, **one self-contained ES module using Node built-ins only** (contract §2, §4).
    It runs inside the node's process: long work goes to the programs it downloads and starts, never onto the node's
    event loop, and it registers no routes and opens no ports itself. A role that needs another language (the desktop's
    own interfaces, from contract version 7) may put more program files under `server/`, which `index.mjs` starts as
    processes. It stays one module: the node reloads only `index.mjs` after an Update, so a second module would stay
    as the old version had it;
  - `skills/<name>/` (from contract version 8): the skills it gives agents;
  - `ui/`: its page, shown in a sandboxed frame that reaches only its own actions through the page bridge (contract §5).
- **Programs an extension downloads** live in their own repositories and releases (the voice runtime, the AutoByteus
  Tailscale program, Lima and Docker). The extension pins what it downloads: a release version, and a SHA-256 checked
  before use.
- **The catalog** (`catalog.json`): each entry is a package's `extension.json` plus `packageUrl` and `sha256`. A
  workflow signs it with the catalog key; every node verifies it with the public key built into AutoByteus.
- **Scripts:** `scripts/pack.mjs` packs a folder into its package; `scripts/check-catalog.mjs` checks every entry
  against its released package; `scripts/sign-catalog.mjs` signs a catalog for development.
- **Tests:** `tests/<id>.test.mjs` run each server part against scripted programs, with Node's test runner and no
  dependencies (`npm test`). What a scripted program cannot prove has its own live tests in a folder
  `tests/<id>-live/`, run on request (`TESTING.md`).

## Conventions

- **Anything valuable lives in the program an extension downloads or a service AutoByteus runs, never in the package**,
  which is readable on every computer that installs it.
- **One server file, organized by owner.** Because a package has one server module, an extension's owners are sections
  of `server/index.mjs`, each headed by a comment naming what it owns, in the order of the flow: its stored data, the
  program it downloads, the process it runs, the calls it makes, its tools, and last the contract object (`install`,
  `start`, `status`, `stop`, `actions`, `agentTools`), which only calls the sections. Historical-data knowledge (carrying an older version's
  data over) is its own section, called only from `install`.
- **An extension's tools and their skill live with the extension.** It declares the tools in `extension.json` and
  handles them in its server part, and a skill in `skills/` says how to use them: AutoByteus holds no tool,
  instruction or text of a particular extension (contract version 8). A handler checks what the declaration cannot say
  (unknown arguments, lengths), and answers a refusal as a tool result with `isError`, its message and its reason.
- **`ctx.dir` belongs to the extension.** It is kept on Update and deleted on Remove. Files an extension writes there
  are written whole: a new file renamed over the old one, so a write cut short leaves the earlier file. Files holding
  a secret are mode 0600. A file goes outside `ctx.dir` only where the system itself has to find it (Desktop Control's
  app file in the user's applications folder): it is written the same way, and Remove deletes it.
- **Update runs the new version's `install(ctx)` on the old version's `ctx.dir`,** after the node stopped the old part,
  and keeps the old package when `install` fails. So an `install` that changes the folder leaves, after each of its
  steps, a folder the old version still runs from; the step that makes the change visible to the new version comes
  last.
- **`status` answers from what the part already knows**, within the node's 5 s bound; a check that needs the network is
  bounded well inside it and its result kept.
- **A part's errors are messages.** The node answers every error a part throws with `ACTION_FAILED` and the error's
  message, so a part cannot choose another code: the message names the cause in words the owner understands, and the
  part's `status` carries a lasting reason.
- **A program that serves requests for a part ends with the node.** The part keeps a pipe to its stdin and the program
  exits when the pipe closes, so a node that is killed leaves no listener or worker behind (Voice Input's worker and
  transcription server). `stop(ctx)` finishes within the node's 5 s.
- **A program that drives the user's own machine is tried only on a stand-in.** A shell started from a desktop inherits
  that desktop's session, so such a program run there opens prompts on the user's screen. Desktop Control's program
  and its test helpers run only inside the test desktop's container.
- **Developer overrides** of a download location come from the node's environment (for example
  `AUTOBYTEUS_VOICE_INPUT_MANIFEST_URL`), and every download is still checked against its SHA-256.
- **Releases follow the order in the README**, each step on the founder's word: the program, then the package, then
  the catalog entry.

## Project Design Documents

- `README.md`: each extension's specifics, the tests and the release steps.
- AutoByteus's `autobyteus-server-ts/docs/modules/extensions.md`: the extension contract and what the node does.

## Design Cases

None yet. New cases are appended with the next `DC-` number.
