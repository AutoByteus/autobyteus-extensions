# Releasing AutoByteus extensions

## Finalization and decision

Nothing is released without the founder's word. Follow the [per-extension order](README.md#releasing).
Package and catalog are separate approvals. Releasing the desktop does not release either.

Use a ticket branch (`codex/<ticket>`) off `origin/main` in AutoByteus/autobyteus-extensions.
Integrate current main and follow [TESTING.md](TESTING.md). Before pushing even the ticket to this
public repository, check the new commits with `gitleaks git --log-opts="origin/main..HEAD" --redact .`.
Never commit dist, node_modules, credentials or signing material. Use portable paths (including on
Windows). Merge with `--no-ff` off a freshly fetched main; recheck the second parent, tree and scan
before pushing to main. Stop if main advanced.

## Package

On the merged, approved main revision, check that the tag is unused, matches the package's
`extension.json` version and pins only released dependencies. Do not change the catalog yet.

```sh
tag="${id}-v${version}"
git tag -a "$tag" "$commit" -m "$id $version"
git push origin "refs/tags/$tag"
```

[Release an extension](.github/workflows/release-extension.yml) tests and packs that commit and
publishes the archive and checksum with generated package notes, not as Latest. Follow the run to
success. Download both files via the public release URLs; verify the SHA-256 and compare the extracted
files with the tagged package. A package alone is invisible to nodes.

## Catalog and rollout

After all required app and dependency releases, change only the approved entry of `catalog.json`:
the released manifest plus the public package URL and verified SHA-256. Run
`node scripts/check-catalog.mjs catalog.json`, merge the reviewed entry into main and confirm the
published baseline and other entries have not changed. On approval:

```sh
gh workflow run release-catalog.yml --ref main
```

[Release the catalog](.github/workflows/release-catalog.yml) tests, checks every package and signs
with the repository secret against `catalog-public-key.pem`. Never access the private key. Watch the
exact main revision to completion. The fixed release `catalog` replaces two assets: fetch
`extensions-catalog.json` and its `.sig` anonymously, allowing a bounded wait for cache propagation.
Require byte equality with main and verify the Ed25519 signature with both this repository's and the
app's built-in public keys. Check an install on an isolated node. No hosted deployment: nodes fetch
the catalog on opening Extensions; users choose Install or Update.

## Recovery

Stop later steps on any failure. Inspect logs and published assets first, especially after an
interrupted two-file catalog upload. For a transient platform failure retry only failed jobs
(`gh run rerun <id> --failed`) after confirming the approved revision and no conflicting assets.
Do not move published tags or replace package bytes. Fix a defective package with a new version.
Restoring a previous signed catalog requires approval and republication through the same checks;
it does not downgrade installed packages or undo saved data.
