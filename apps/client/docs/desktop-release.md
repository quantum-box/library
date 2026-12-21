# Desktop release and self-update

The desktop app ships through GitHub Releases on `quantum-box/library` and updates
itself from that same feed via `tauri-plugin-updater`.

## Release feed

`.github/workflows/desktop-release.yml` builds macOS (arm64 + x86_64), Linux, and
Windows bundles and uploads them to a release, together with a `latest.json`
manifest (`includeUpdaterJson: true`). The app polls:

```
https://github.com/quantum-box/library/releases/latest/download/latest.json
```

`releases/latest` resolves to the newest published, non-prerelease release in the
whole repository — so any other component that starts publishing releases here
would hijack the update feed. Keep this repository's releases to the desktop
client, or move the feed to an explicit tag URL.

## Automatic releases after merge

Every push to `main` (including each merged PR) starts Desktop Release. When the
push changes nothing under `apps/client`, `prepare-release` succeeds with
`build=skip` and every later job is skipped: no tag, draft, or release is made.
A manual dispatch has no previous SHA to compare with, so it never skips this way.
The workflow runs the client lint, tests, type check, and build before packaging.
It creates a draft first and publishes only after all four platform builds pass
and the updater manifest has every platform, a signature, and a nonempty matching
release asset. Failed builds keep the previous public feed intact.

## Bump the version during implementation

Every PR that changes `apps/client` must include a desktop version bump before it
is opened Ready. The desktop app also builds `packages/local_workspace` and
`packages/notebook`. To ship a change confined to either shared crate on desktop,
bump the client version in the same PR. Other PRs need no bump. Run this command
from `apps/client`.

```sh
npm version patch --no-git-tag-version
```

Commit both `apps/client/package.json` and `apps/client/package-lock.json` with
the implementation. Use an explicit minor/major version when appropriate. The
`desktop-version` PR CI job compares against the fetched target branch and rejects
an unchanged/lower version, mismatched npm lock metadata, prerelease versions, or
versions outside MSI limits. If another PR merges with the same version, refresh
main and bump again before merging. Keeping the PR up to date is necessary to
re-run the check against the new base; this change does not modify branch rules.

After merge, the release job reads that committed version and tags the exact main
commit as `library-v<version>`. It checks the version also increased from the
push's previous main SHA. It never changes package files or creates a version
commit. The reviewed PR, main source, release tag, bundled app, and updater feed
therefore use the same version. Tauri reads the package version; the Rust crate
version is not the app version. No long-lived PAT or main write-back is needed.

The entire release workflow uses a shared concurrency group with `queue: max`
and `cancel-in-progress: false`. Successive merges wait instead of replacing the
pending run. GitHub supports at most 100 waiting runs in this queue; overflow is
canceled and must be retried. Within a release, platform builds remain serial
because tauri-action updates the same `latest.json` asset. A release takes about
35 minutes plus validation and queue time.

The published manifest uses tag-specific download URLs, so fetching a manifest
just before another release cannot pair an old signature with a newer binary.
An older retried version is published with `make_latest: false` when a newer
stable Library release already exists. After publishing, the workflow downloads
and validates the public version-specific manifest; failure stays visible in
Actions. A successful source merge or PR CI alone is not release completion.

## Retry and verify

- Rerun a failed Desktop Release run, or dispatch it on **main** with the full
  original main commit SHA in `source_sha`. Empty input releases the dispatch's
  main SHA. Commits outside main first-parent history are rejected.
- Retries reuse the existing tag and draft. If already published, packaging is
  skipped and the public manifest is checked again. Published assets are never
  replaced by a retry. A conflicting tag fails rather than being overwritten.
- Draft creation passes the returned release ID directly to packaging. The
  REST release-by-tag endpoint only returns published releases, so it must not
  be used to retrieve a newly created draft. Existing drafts are found through
  the authenticated, paginated release list.
- Verify all release jobs, the published `library-v<version>` assets and public
  `latest.json`, then Check for Updates in an installed app. App installation and
  the original application error remain separate checks.
- For MSI patch-limit rollover (65535), bump the minor or major version in the
  implementation PR. Do not manually create or move release tags.

The automation uses the workflow's short-lived `GITHUB_TOKEN` with `contents:
write` only for release preparation, asset upload, and publication. Repository
settings, permissions and signing-key changes remain governance Terraform work.

## The pinned Windows upgrade code

`bundle.windows.wix.upgradeCode` in `tauri.conf.json` is pinned to
`053a7581-a632-5412-942e-82424a9627c5`, the UUID v5 that Tauri derives in the DNS
namespace from `Library Client.exe.app.x64` — the product name this app shipped
under through 0.1.6.

Windows identifies an MSI product by its upgrade code. Tauri generates one from
`<productName>.exe.app.x64` unless told otherwise, so renaming the product would
silently change it and Windows would install the update *alongside* the old
version instead of over it. The code is pinned to the old derivation so existing
installs keep upgrading. Never change it. `npx tauri inspect wix-upgrade-code`
prints what the current config would otherwise generate.

## Required repository secrets

| Secret | Purpose |
| --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | minisign private key. The app refuses any update whose signature does not match the `plugins.updater.pubkey` baked into `tauri.conf.json`. |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Passphrase for that key (empty string if generated without one). |

Losing the private key means shipped clients can no longer be updated — they will
reject bundles signed by any replacement key, and every user has to reinstall by
hand. Back it up somewhere durable.

To rotate or regenerate:

```bash
npx tauri signer generate -w ~/.tauri/library-client-updater.key
```

Then put the public key in `plugins.updater.pubkey` and the private key in the
repository secret. Both halves must ship together.

## Client behaviour

`src/lib/appUpdate.ts` and `src/components/AppUpdateNotice.tsx` implement the flow:
a background check five seconds after opening Library Cloud, plus a manual "Check for updates"
entry in the account menu. The local workspace starts without a background check. On macOS the same check also sits in the native menu
bar under `Library ▸ Check for Updates…`; `src-tauri/src/macos_menu.rs`
builds that item and emits `library-check-for-updates` to the front tab, which
`listenForMenuUpdateCheck()` bridges onto the in-app path. When an update exists
the user is shown the version and release notes and chooses whether to install;
installing downloads, applies, and relaunches.

The updater plugin is registered on desktop targets only, so the web build and the
iOS/Android builds never reach it — `isDesktopApp()` gates every call.

## Code signing

macOS bundles are neither signed nor notarized, and Windows bundles are not
codesigned. That does not block self-update — Tauri verifies its own minisign
signature — but first-time installs still trip Gatekeeper and SmartScreen.
