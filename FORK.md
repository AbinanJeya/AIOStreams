# Personal fork of AIOStreams

This fork is upstream [Viren070/AIOStreams](https://github.com/Viren070/AIOStreams) plus a few
desktop-app changes, built on GitHub Actions.

## What differs from upstream

- **Custom libmpv (Windows x64).** `packages/desktop/fork.pin` names a VapourSynth-enabled
  libmpv-2.dll hosted on this fork's `libmpv-custom` release, which
  `packages/desktop/scripts/fork-swap-libmpv.ps1` swaps in after the stock libs are fetched.
- **Updates come from this fork.** `packages/desktop/app/src/updates.rs` points at this fork's
  releases, so the app's own updater installs fork nightlies and keeps the custom libmpv.
- **Fork Sync** (`.github/workflows/fork-sync.yml`) merges upstream `main` every 4 hours and
  dispatches Desktop Nightly when app code changed. On a merge conflict it opens an issue.
- The repo variable `DESKTOP_PLATFORMS` (set to `windows`) limits which apps the nightly builds.

The mpv config (`%APPDATA%\AIOStreams Desktop\mpv`) and the AI engine in `C:\mpv-ai` are local
and are not part of this repo; updates leave them alone.

## Changing the libmpv

Upload the new DLL to the `libmpv-custom` release (replacing `libmpv-2.dll`), put its SHA-256 in
`packages/desktop/fork.pin`, commit, and run Desktop Nightly.
