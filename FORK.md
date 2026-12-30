# Personal fork of AIOStreams

This fork is upstream [Viren070/AIOStreams](https://github.com/Viren070/AIOStreams) plus a few
desktop-app changes, built on GitHub Actions.

## What differs from upstream

- **Name and logo.** Upstream's, as are the Windows package id, the settings folders and `aiostreams://`
  links, so it installs over the official app. Only the version picker in Settings has a name of its own
  for this fork, to tell the two apart.
- **Front page.** `.github/README.md` is what GitHub shows for this fork. The root `README.md` stays
  upstream's, so its edits merge without conflicts.
- **Issue forms.** `.github/ISSUE_TEMPLATE/` holds this fork's own form. Fork Sync keeps it when merging;
  when merging by hand, keep this fork's too.
- **Custom libmpv (Windows x64).** `packages/desktop/fork.pin` names a VapourSynth-enabled
  libmpv-2.dll hosted on this fork's `libmpv-custom` release, which
  `packages/desktop/scripts/fork-swap-libmpv.ps1` swaps in after the stock libs are fetched.
- **Updates come from this fork.** `packages/desktop/app/src/updates.rs` points at this fork's
  releases, so the app's own updater installs fork nightlies and keeps the custom libmpv.
- **Switching to the official app.** Settings, Desktop app offers Stable and Nightly, the official
  app's, beside this fork. Picking one downloads it whole (never its deltas), and restarts into it.
  The official app has no way back: this fork's installer goes over it, as it has the same package id,
  and keeps its settings. The fork ignores the channel the official app saved. Upscaling for a TV stops
  starting with Windows while the official app is there. `fork-installer-test.yml` installs this fork
  over both official versions on a clean Windows.
- **Fork Pages** (`.github/workflows/fork-pages.yml`) publishes the web app to
  <https://abinanjeya.github.io/AIOStreams/> on every change to it, for trying it in a browser.
- **Fork Android** (`.github/workflows/fork-android.yml`), run by hand, builds the Android app as
  "AIOStreams Debug", beside the official one, for looking into something on a phone. Its APKs are signed again with one PC's
  `~/.android/debug.keystore` (`apksigner sign --ks`) and put on the `android-fork` release, so a
  newer one installs over an older. It does not update itself.
- **The app for phones and TVs** (`.github/workflows/fork-android-tv.yml`) is the Android app as an app of its
  own, `io.github.abinanjeya.aiostreams.tv`. Every change to the web or Android app builds it, tries
  it on a TV and a phone emulator (`.github/fork/`) and puts it on the `android-nightly` release, which installed
  copies update from. They install an update by themselves once the app is out of sight, with no video or
  download open, and the PC app the next time it starts. "Install Updates Automatically" in Settings
  turns that off, and the app asks first. A phone waits five minutes, in case it was only left to look
  something up (`UpdateWhenLeft.kt`). Android 12 and later allow it once the device has let the app
  install apps, which it asks for with the first update. The key it is signed with is made once with
  `packages/android/fork-signing-key.ps1` and kept in `~/.android/aiostreams-tv.keystore` and the
  `ANDROID_*` secrets. Losing it means installing the app anew. Without it, builds are only tested.
- **CSS links.** Upstream pins CSS added by its address until you press Update. Here each device reads the
  address when the app opens and every 6 hours after, and keeps the last CSS that arrived. `cssLinksFollow`
  turns that off, which pins what the device shows. Community CSS still waits.
- **Top 10 rows.** A row on Home or in a collection named as a top ten ("Top 10 Movies",
  "Netflix Top Ten") ends at ten titles and has `data-ranked` on it, so custom CSS can number it without knowing the catalog's id.
- **Fork Sync** (`.github/workflows/fork-sync.yml`) merges upstream `main` on a schedule (set to every 4 hours, though GitHub runs it about once a day) and
  dispatches Desktop Nightly when app code changed. On a merge conflict it opens an issue.
- **Capitals.** English labels are written With Each Word Capitalised, where
  upstream capitalises the first only. `packages/web/title-case.ts` does it as
  the catalogs are built, so upstream's strings and `.po` files stay as they are
  and new labels get it too. Sentences and messages are left alone; a label or
  sentence it guesses wrong goes in the lists at the top of that file.
- **Upscalers.** mpv.conf's `[upscaler-*]` profiles (labelled by `profile-desc`, each with
  `profile-restore=copy`) are presets. Settings pick one for anime and one for live action, for
  videos up to 1080p; the player's Upscaler button picks one for what plays, and U turns it off
  and on. Automatic leaves it to mpv.conf's own `profile-cond` rules. A preset that can't keep up
  with the video for about ten seconds comes off for that file. While the video is sped up an AI
  (VapourSynth) preset is off with its model kept loaded: the app sets `AIOSTREAMS_SPED_UP` in its
  own environment, on which the scripts in `C:\mpv-ai` pass frames on (`aiostreams_speed.py`). A
  script that doesn't mention either gets every second frame or fewer instead.
  Making an AI model ready for a new picture size takes minutes, for which mpv would answer
  nothing. So the app sets `AIOSTREAMS_PLAYER` to its process id, on which the same helper stops
  such a script with `AIOSTREAMS_NOT_READY`; the video plays on without it while a process beside
  the player's makes the model (`core/src/aside.rs`), and then it comes on.
  While mpv.conf has presets they replace the app's own Anime upscaling and Super resolution. Code: `core/src/upscalers.rs` in
  `packages/desktop`, and `packages/web/src/lib/hosts/shell/upscalers.ts`.
- **Anime flag.** The app sets `user-data/aiostreams/anime` in mpv to `yes` or `no` for anime
  (AniList, Kitsu, MyAnimeList or AniDB ids, or an Anime genre or tag). While a preset is on or
  changing it is something else, so mpv.conf's upscaling rules should match only on `yes` or `no`.
- **Episode ratings.** Each episode's thumbnail on a show's page has its IMDb rating, from a
  small service beside the server (`packages/imdb-ratings`) that reads IMDb's data files. Every
  30 minutes it asks IMDb's download locations around the world for a newer one, as each keeps its
  copy for a day.
  Its data has no air dates, so a season is matched by the number of episodes in each season, or
  else in each year, and left alone where that isn't certain. Then, or with no such service, it is OMDb's with an OMDb
  key in Settings, Browsing, or TMDB's with only a TMDB key, matched by number where the air dates
  agree, else by air date. The keys are kept on the device and out of problem reports. Code:
  `lib/episode-ratings.ts`, `lib/imdb.ts`, `lib/omdb.ts` and `lib/tmdb.ts` in `packages/web/src`.
- **IMDb service.** `python packages/imdb-ratings/make-compose.py` prints the whole stack for
  Dockhand; print and deploy it again after changing its code. The proxy sends the path prefix
  `/jellyfin/imdb-ratings` of AIOMetadata's address to `imdb-ratings:8080`. It answers only those
  signed in to that AIOMetadata, as IMDb's files are for personal use and not for publishing.
- **Discover.** A search by genre, language, year, IMDb rating and length, in place of opening one
  catalog after another; those are in the menu of its title, with the searches saved. The IMDb
  service answers with the ids that fit (`matching` in `server.py`), and AIOMetadata fills them in as
  its own titles, 25 ids to a question at most. No key is needed. IMDb's files don't say which
  language a title was made in, so the service asks Wikidata once a week. What is popular now is what
  gained the most votes over the last week, for which it keeps each day's votes. Without the service,
  or with one from before this, Discover is as it is upstream. Code: `features/finder.ts` and
  `app/discover/finder.tsx` in `packages/web/src`.
- **Calendar.** Opens on this week and the four after it, where upstream shows the month, and fits the
  window without scrolling (three or four weeks on a short one, such as a TV); the arrows move by as
  many weeks as it shows (`/calendar?from=2026-12-27`). A show's episodes of one day are one entry. What
  aired and wasn't watched says "Out Now", and a day's list has a Play button for it
  (`features/airing.tsx`, shared with the Upcoming row).
- **Channel search.** Live TV has a search box, which narrows the guide or the list to the channels
  of every group whose name matches (`foundGroup` in `features/live-tv/live-tv.ts` in
  `packages/web/src`). The server does the searching, and AIOMetadata answers with 100 at most.
- **Live TV categories.** A server with 30 groups or more gets them sorted by their names, as IPTV
  providers write them (`CA| TSN SPORT`), in `features/live-tv/categories.ts`: events, sports by kind,
  films, kids, series, news, documentaries, music, 24/7, streaming services, languages, countries,
  radio, religion and 4K. What the names mean is in `words.ts`: codes, languages, kinds and sports. A
  category holds the provider's own groups, never a list merged from them; one group can be in
  several, and all of them are in All groups. A list of more than 12 is sorted again, by country, kind
  or sport, to any depth. The channel list shows them in two columns before the channels
  (`app/live-tv/_components/categories.tsx`); the guide and phones have them in the group menu. Each
  sport, and most Indian languages, end with "More Boxing" and the like: its channels in groups not its
  own, found by searching for its words (`themeChannels`). Holding OK, or a right click, pins a group
  or category to the first column, and the pinned countries (Canada, US, UK and Asia to begin with)
  come first in each list; pins follow the profile (`livePins`).
- **Live TV events.** Event channels are named after what is on them, in a dozen ways, and most are
  empty. `features/live-tv/events.ts` reads the names of every event group of the pinned countries
  into a title, a time in the viewer's own zone and a sport, for the lists On now, Today, Tomorrow,
  Later this week and one of each sport. A name with no zone is in its country's time, and Eastern for
  the Americas. The servers behind hand out the list they have and fetch a new one after, so the app
  takes a small look as it opens (`useLiveTvWarmUp`), and a list over 12 hours old says so. The events are read as
  Live TV opens (`useEventsAhead`), without asking what is on now, which the server would look up for
  seconds for channels that have no guide. An event
  group opened by itself leaves out channels with nothing on and puts those that are over last.
- **Live TV on a TV** moves as the set-top boxes of IPTV providers do, in the app's own look
  (`features/live-tv/box/`): the categories are cards, left and right, with the groups of the one the
  keys are on above it, up and down; a group's channels are beside the picture, which the first OK
  plays in and the second fills the screen with; left goes back to the groups and right to the
  channel's guide, a day at a time. Holding OK has the favourite, sorting and search. While watching,
  OK lists the channels over the picture, left goes back to the last one, right and each change show
  what is on, and holding OK has the player's controls. A remote's coloured keys work where it has
  them. Settings, Browsing turns it off for that TV (`liveTvBox`); phones and computers never have it.
- **Live TV guide.** Providers have no guide for many channels, and some give every programme an hour
  late. The service beside the server (`packages/imdb-ratings/guide.py`) keeps EPGShare01's guides
  for Canada, the US, the UK and India, and finds a channel in them by its name, its country and, for
  a US station, its call sign and network. `useSchedules` asks it along with the server
  (`features/live-tv/guide.ts`): its programmes come first and the provider's fill the rest. A channel
  with catch-up keeps the provider's, moved to the right hours. Without the service nothing changes.
- **Favourites, Watchlist and Watched.** Three pages, each with its own button. Watchlist is what
  was added to it (the server's favourites, with any a tracker's watchlist lists) and not started
  yet; its second tab, Watching, is what was started, added or not, without dropped shows; Watched
  is every film and show watched to its end. A title is in one of the three at a time, save one
  being watched again, which is in Watching too, with how often it was watched. Home leaves out next
  episodes of shows with nothing watched. Only the app sorts them so: the server and trackers keep a
  started title as added. Home's Continue Watching title opens Watching, though a TV's remote passes
  over row titles. A show counts as watched while every aired episode is. The app puts both together
  itself (`lib/jellyfin/watched-lists.ts` in `packages/web/src`), from all favourites and the whole
  history.
  They are read a few seconds after the app starts and after something was played
  (`components/shell/lists-ahead.tsx`), and only the newest part of the history when the rest is as
  it was saved; all of it is read again when it isn't, and once a week. Favourites is only what the user pressed the heart on, which the
  server can't tell from a tracker's, so it is kept in the user's display preferences
  (`lib/jellyfin/hearts.ts`) and no other app shows it. The pages are in `app/watchlist/page.tsx`;
  upstream's `app/favourites/page.tsx` is kept as it is, unused, so its changes still merge.
  Favourite channels stay on the Live TV page. A movie or show rated 9 or higher (Settings, Browsing,
  Favourites) is a favourite too, while its rating stays that high and the heart hasn't taken it
  off. Ratings given elsewhere count for titles in the other two lists.
- **Signing in from a phone.** On a TV, adding a server and "Sign in with your phone" show a QR code
  for a page the app serves on the home network while signing in (`PhoneSetup.kt`,
  `res/raw/phone_setup.html`). The phone gives the TV the server's address and approves its Quick
  Connect code; the password goes from the phone to the server only. The page's side is
  `components/phone-code.tsx` and `lib/hosts/shell/phone.ts` in `packages/web/src`.
- **Upscaling by a computer.** The TV app has a computer on the same network upscale video of up to
  1080p. Automatic uses the best preset the computer keeps up with, apart for anime and the rest; the TV's Upscaler button picks another. "Best" is the order of the `[upscaler-*]` presets in `mpv.conf`, those with "anime" in their name or label being for anime. On the computer, Settings > Player > "Upscale for My TV" runs a service in the
  background (port 47610, `core/src/tv_upscaling.rs` and `app/src/tv_upscaling.rs`), which starts
  with Windows and only answers paired TVs. It upscales with an AI preset of `mpv.conf` and encodes
  the picture alone, in pieces of 48 frames. The TV (`exoplayer/pc/`) plays the file itself, changes
  to the computer's picture where enough of it is ready, and keeps the file's own sound and
  subtitles. A second player shows that picture on a layer over the file's, by the first one's clock
  (`PcScreen.kt`, `FollowedClock.kt`), so the sound never stops; it needs Android 10. Every AI preset
  is offered, but not RTX VSR, which only works on a screen. An open page has the computer make its
  first two minutes (`/early`), and an unused computer builds engines for common picture sizes and times them (`speeds.json`), so that the TV can grey out those too slow for what plays. The
  computer makes the whole video, from where the TV is on, then the next episode,
  which can start with its picture. Pieces are kept in `AIOStreams upscaled` on the drive with the
  most room, or the one picked in Settings: up to 60 GB for a week, with 20 GB left free. The TV
  goes back to the file's picture after a skip to a part not made yet, when the computer falls
  behind, when the upscaler is too slow for the video, and above 1.25x speed. The player's statistics say what the computer is doing. A new picture size
  first has an engine built for it, which takes a few minutes. Set `AIOSTREAMS_TV_DIR` to try the
  service with settings and pieces of its own, on this computer only, and `AIOSTREAMS_TV_PORT` to run
  it beside the installed one.
- The repo variable `DESKTOP_PLATFORMS` (set to `windows`) limits which apps the nightly builds.

## The AI upscalers

The installer stays small and the app fetches the rest (`core/src/ai_upscalers.rs`,
`app/src/ai_upscalers.rs`), on 64-bit Windows with an NVIDIA RTX card and driver 580 or later:

- Python, VapourSynth, vs-mlrt with TensorRT and the models, each at one pinned version from its
  maker's own page and checked against a SHA-256. Only the parts used are fetched, by ranges.
- They go in `%LOCALAPPDATA%\AIOStreams Desktop\upscalers\1`, which uninstalling removes. The scripts and
  presets there come from `core/src/ai_upscalers/` and are written again at every start, so change
  them here. Raise the folder's number to fetch new pieces.
- The presets are read before `mpv.conf`, which can change what they set. NVIDIA's comes at the start and
  the AI ones once they are installed, without a restart. `VSSCRIPT_PATH` points libmpv at the engine.
- The download waits while something plays, on a connection with a data limit until it is started in
  Settings, and stops for good when stopped there.
- An engine takes one picture size and minutes to build. So videos share the few in `SIZES`
  (`aiostreams_ai.py`): a smaller one is extended to the next, and the extra comes off after. Until
  that is built it uses the one above, if that is not much larger. While the app is open,
  nothing plays and the graphics card is free, `prepare.py` builds them one by one.
  Settings, Player counts them meanwhile.
- Where `mpv.conf` has an `[upscaler-*]` profile or uses VapourSynth, none of this happens. That is the
  computer this fork is made on, whose own setup is in `C:\mpv-ai` and isn't part of this repo.
- To try it as on a new computer, put an empty file named `.portable` beside a copy of the app's
  `current` folder. All its data is then in `data` there.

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
