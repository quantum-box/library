# iOS TestFlight Releases

Every push to `main` builds a signed iOS archive and uploads it to TestFlight.
The workflow is [`.github/workflows/ios-testflight.yml`](../../../.github/workflows/ios-testflight.yml);
it can also be run by hand from the Actions tab, optionally with an explicit
build number.

## What the workflow does

1. Generates the Xcode project with `tauri ios init`, then copies the app icon
   in with `npm run tauri:ios:icon`. The project is not committed —
   `src-tauri/gen/` is ignored — so the App Store build comes out of
   `src-tauri/tauri.conf.json` plus `src-tauri/tauri.ios.conf.json` exactly like
   a local one does.
2. Builds with `tauri ios build --export-method app-store-connect` and
   `bundle.iOS.bundleVersion` set to the workflow run number.
3. Uploads the resulting IPA with `xcrun altool --upload-app`.

`CFBundleShortVersionString` is the version in `apps/client/package.json`, the
same version the desktop release tags. `CFBundleVersion` is the workflow run
number on its own: unique and increasing across uploads, which is what App Store
Connect requires — it rejects a build number it has already accepted for a
version.

The run number is set through `bundle.iOS.bundleVersion` rather than the CLI's
`--build-number`, because that flag *appends* to the app version. With a
three-component version like `0.1.22` it produces the four-component
`0.1.22.<run>`, and `CFBundleVersion` may hold at most three period-separated
integers — App Store Connect rejects the upload with ITMS-90257.

When pushes arrive faster than a build takes, GitHub keeps only one pending run
per concurrency group, so the newest main commit wins and the ones it superseded
are skipped. main is linear, so the build that wins already contains them. Use a
manual run if a specific commit has to reach TestFlight.

The IPA is also attached to the run as an artifact for 14 days, so a build that
uploaded but failed processing can still be inspected.

## Xcode and the iOS SDK

The upload job runs on the `xcode-27` runner label (Apple Silicon, macOS 27,
Xcode 27). App Store Connect stops accepting builds made with an SDK older than
iOS 27 in April 2027, and `macos-latest` still defaults to Xcode 26. It is a
standard GitHub-hosted runner, so it costs nothing for this public repository.
The job fails before building if the SDK is older than 27, and the *Locate IPA*
step logs the `DTSDKName` of the IPA it is about to upload.

Building with the iOS 27 SDK changes these things for this app:

- **Scene life cycle.** An app without it does not launch
  ([TN3187](https://developer.apple.com/documentation/technotes/tn3187-migrating-to-the-uikit-scene-based-life-cycle)).
  `src-tauri/Info.ios.plist` declares `UIApplicationSceneManifest`, and tao
  0.37 or later supplies the scene delegate. Tauri 2.11 ships tao 0.35, so do
  not go back below Tauri 2.12. iOS may disconnect a backgrounded scene, which
  destroys the window, so `src-tauri/src/lib.rs` keeps the process alive and
  recreates the window when the next scene is requested.
- **Swift plugins need `llvm-tools`.** Xcode 27 builds their exports as local
  symbols, and `swift-rs` fixes that with the toolchain's `llvm-objcopy`. The
  workflow and `rust-toolchain.toml` install the component.
- **`UIDesignRequiresCompatibility` is ignored.** The app never set it, so it
  already uses the current system design.

The minimum iOS version is unchanged (`bundle.iOS.minimumSystemVersion`).

## App icon

`tauri ios init` renders the asset catalog from the CLI's own template, which
ships Tauri's placeholder AppIcon, and nothing in the CLI copies
`src-tauri/icons/ios` into it — `tauri icon` writes into the generated catalog
directly, and only when the project already exists. From a clean checkout, which
is every CI run, that means the placeholder unless something puts the real icons
there. `scripts/sync-ios-app-icon.mjs` (`npm run tauri:ios:icon`) does, copying
`src-tauri/icons/ios/*.png` over the generated
`src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset`. It runs after every
`tauri ios init`, including inside `npm run tauri:ios:init`, and fails if the
catalog wants a filename the icons directory does not have rather than leaving
that one slot as Tauri's.

The 1024×1024 `AppIcon-512@2x.png` must stay opaque; App Store Connect rejects
an app icon with an alpha channel during processing, after the upload has
already succeeded.

## Export compliance

`src-tauri/Info.ios.plist` sets `ITSAppUsesNonExemptEncryption` to `false`, and
Tauri merges it into the generated `Info.plist` on every iOS build. Answering in
the build is what keeps TestFlight builds from parking in *Missing Compliance*
until a human answers the questionnaire in App Store Connect.

`false` is the truthful answer today: the app ships no cryptography of its own,
and its only encryption is HTTPS/WSS through the operating system's TLS, exempt
under the standard categories. The desktop updater's signature check is not on
iOS at all — `tauri-plugin-updater` is behind a `cfg(not(target_os = "ios"))` in
`src-tauri/Cargo.toml`. If the app ever encrypts data itself, this has to become
`true` and the app needs the matching compliance documentation.

## Current state

Set up on 2026-09-08 and verified end to end: the App ID
`com.quantumbox.library` is registered to team `J8429VCGMR`, the App Store
Connect record exists as **Planet Library** (the plain name `Library` was
already taken by another developer), and the three secrets below are configured
on this repository from an Admin key named `library-ios-ci-admin`. The first
successful upload was build 7 of 0.1.27.

The rest of this section is what to redo if the key is ever revoked or the app
has to be recreated.

## Required setup

The app record must exist in App Store Connect for the iOS bundle identifier:

```text
com.quantumbox.library
```

That is not the identifier in `tauri.conf.json`. Desktop is frozen on
`com.quantumbox.library.client` — changing it would orphan every installed
copy's macOS settings, Keychain items, and Windows uninstall entry — so iOS
overrides it in `src-tauri/tauri.ios.conf.json`, which Tauri merges over the
base config for iOS builds only. Nothing else in the file needs to be repeated;
the merge is per key.

Create an App Store Connect API key (Users and Access → Integrations → App Store
Connect API) with the **Admin** role. Admin is not overkill here: cloud signing
for *distribution* is gated on it, and an App Manager key gets far enough to
build and sign the archive before failing the export with `Cloud signing
permission error`. A key's role cannot be changed after it is created, so
picking the wrong one means issuing a new key. Then set three repository
secrets:

| Secret | Value |
| --- | --- |
| `APPLE_API_KEY_ID` | The key ID, e.g. `2X9R4HXF34` |
| `APPLE_API_ISSUER_ID` | The issuer ID shown above the keys table |
| `APPLE_API_KEY_P8` | The downloaded `AuthKey_<id>.p8`, base64 encoded |

```bash
base64 -i AuthKey_2X9R4HXF34.p8 | pbcopy
```

```bash
gh secret set APPLE_API_KEY_ID
gh secret set APPLE_API_ISSUER_ID
gh secret set APPLE_API_KEY_P8
```

Apple issues the `.p8` exactly once, so keep a copy outside CI.

Until all three secrets exist the workflow skips on `main` with a warning rather
than failing the branch; a manual run fails, because someone asked for an upload
and did not get one.

The Apple team is `J8429VCGMR`, set as `bundle.iOS.developmentTeam` in
`tauri.conf.json`. `APPLE_DEVELOPMENT_TEAM` overrides it for a different team.

## Signing

Signing is Xcode automatic signing driven by the API key: `tauri ios build`
passes `-allowProvisioningUpdates` with the key, and App Store Connect issues a
cloud-managed distribution certificate and provisioning profile. Nothing has to
be exported from anyone's Keychain, which is the point — a certificate stored as
a CI secret expires, and its private key lives in one person's login keychain.

If the team ever has to pin a specific certificate and profile instead, add
`IOS_CERTIFICATE` (base64 of the `.p12`), `IOS_CERTIFICATE_PASSWORD`, and
`IOS_MOBILE_PROVISION` (base64 of the `.mobileprovision`) to the build step's
`env` at that point. Do not wire them up in advance against secrets that may not
exist: an unset secret expands to an empty string, and Tauri branches on the
variable being present, not on it having a value — an empty `IOS_MOBILE_PROVISION`
sends it down the manual-signing path and it dies in `security import`.

## Failure modes worth recognizing

- **`No IPA was produced by the iOS build`** — the archive step failed earlier;
  read the `xcodebuild` output above it rather than this step.
- **`The provided entity includes an attribute with a value that has already
  been used`** — the build number is not unique. Re-run with an explicit larger
  `build_number` input; this happens when the run number is reset or a build
  was uploaded from a laptop.
- **`ITMS-90257 ... CFBundleVersion ... at most three non-negative integers`** —
  something reintroduced `--build-number`, or the bundle version grew past three
  components. It must stay a bare integer.
- **Upload succeeds, build never appears** — App Store Connect processing
  failed, usually on an invalid icon. The rejection arrives by email, not in the
  workflow log. A build stuck in *Missing Compliance* rather than rejected means
  `ITSAppUsesNonExemptEncryption` did not reach the bundle; check that
  `src-tauri/Info.ios.plist` is still there.
- **TestFlight shows the Tauri logo** — the icon copy did not run. `tauri ios
  build` on a project generated without it keeps the placeholder; re-run
  `npm run tauri:ios:icon` and rebuild.
- **`exportArchive Cloud signing permission error`** followed by `No profiles
  for 'com.quantumbox.library' were found` — the API key is not an Admin key.
  The archive builds and signs first, so this looks like a late failure rather
  than a credentials problem.
- **`MinimumOSVersion too low`** (warning, code 90068) — from Spring 2027 Apple
  refuses uploads below iOS 15.0. `bundle.iOS.minimumSystemVersion` in
  `tauri.conf.json` is 16.4, so this should not appear.
- **Signing asks for a device-provisioning profile** — the export method
  defaulted away from `app-store-connect`; check the build step's flags.
- **`Undefined symbols ... __swift_FORCE_LOAD_$_swiftCompatibility56`** — the
  linker looked for Swift's compatibility libraries under the Metal toolchain
  instead of `XcodeDefault.xctoolchain`. The runner has a Metal toolchain
  mounted and a laptop usually does not, so this fails only in CI. Tauri CLI
  2.11.0 and later generate the explicit `$(DEVELOPER_DIR)/Toolchains/
  XcodeDefault.xctoolchain` search path; do not go back below it
  ([tauri#14864](https://github.com/tauri-apps/tauri/issues/14864)).

## Local reproduction

```bash
cd apps/client
npm ci
npm run tauri:ios:init
npm run tauri -- ios build --export-method app-store-connect \
  -c '{"bundle":{"iOS":{"bundleVersion":"1"}}}'
```

Uploading by hand needs the same key in
`~/.appstoreconnect/private_keys/AuthKey_<id>.p8`:

```bash
xcrun altool --upload-app --type ios \
  --file src-tauri/gen/apple/build/arm64/Library.ipa \
  --apiKey "$APPLE_API_KEY_ID" --apiIssuer "$APPLE_API_ISSUER_ID"
```
