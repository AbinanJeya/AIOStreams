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
- **Upscaler menu.** The player's controls get an Upscaler button that lists mpv.conf's
  `[upscaler-*]` profiles (labelled by `profile-desc`, each with `profile-restore=copy`) and
  applies one; Auto undoes it. A pick lasts until another file loads. Code: the
  `player-upscaler(s)` messages in `packages/desktop/core` and
  `packages/web/src/lib/hosts/shell/upscalers.ts`.
- **Anime flag.** The app tells mpv whether anime plays (AniList, Kitsu, MyAnimeList or AniDB ids,
  or an Anime genre or tag) as `user-data/aiostreams/anime`: `yes`, `no`, or `switching` for a
  moment in between, when no upscaling profile should match. mpv.conf's `profile-cond`s read it.
- The repo variable `DESKTOP_PLATFORMS` (set to `windows`) limits which apps the nightly builds.

The mpv config (`%APPDATA%\AIOStreams Desktop\mpv`) and the AI engine in `C:\mpv-ai` are local
and are not part of this repo; updates leave them alone.

## Testing a change without installing

```powershell
./packages/desktop/scripts/fork-dev.ps1          # rebuild the page and the app, then run it
./packages/desktop/scripts/fork-dev.ps1 -NoWeb   # Rust changes only
```

It runs the app from this checkout with your normal settings and mpv.conf, using the DLLs from the
installed app, and closes the installed app first (one copy at a time). Nothing is installed, and
the next launch from the Start menu is the installed version again.

## Changing the libmpv

Upload the new DLL to the `libmpv-custom` release (replacing `libmpv-2.dll`), put its SHA-256 in
`packages/desktop/fork.pin`, commit, and run Desktop Nightly.
