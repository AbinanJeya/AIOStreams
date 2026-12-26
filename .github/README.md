<p align="center">
  <img src="../branding/fork/logo.png" alt="" width="140">
</p>

<h1 align="center">AIOAbzamer</h1>

<p align="center">
  A personal fork of <a href="https://github.com/Viren070/AIOStreams">AIOStreams</a>, with AI upscaling, IMDb ratings
  on episodes, and a Watchlist that keeps itself up to date.
</p>

<h2 align="center">Download</h2>

<p align="center">
  <a href="https://github.com/AbinanJeya/AIOStreams/releases/download/desktop-nightly/aiostreams-desktop-win-x64-nightly.exe"><img src="https://img.shields.io/badge/Windows-Download-103A90?style=for-the-badge" alt="Download for Windows" height="40"></a>
  <a href="https://github.com/AbinanJeya/AIOStreams/releases/download/android-nightly/aiostreams-tv-armeabi-v7a.apk"><img src="https://img.shields.io/badge/Android_TV-Download-103A90?style=for-the-badge" alt="Download for Android TV" height="40"></a>
  <a href="https://github.com/AbinanJeya/AIOStreams/releases/download/android-fork/aiostreams-fork-android-arm64-v8a.apk"><img src="https://img.shields.io/badge/Android_phone-Download-103A90?style=for-the-badge" alt="Download for Android phones" height="40"></a>
  <a href="https://abinanjeya.github.io/AIOStreams/"><img src="https://img.shields.io/badge/Web-Open-103A90?style=for-the-badge" alt="Open in a browser" height="40"></a>
</p>

You sign in with the address of an AIOStreams server and your account on it. No server yet? Start with the
official guide to [public instances](https://aiostreams.org/getting-started/public-instances).

| Device            | How to install                                                                                                                                                              | Updates                        |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| **Windows**       | Open the downloaded file. If Windows warns about an unknown publisher, choose **More info**, then **Run anyway**.                                                           | By itself                      |
| **Android TV**    | On the TV, open `github.com/AbinanJeya/AIOStreams` in the free **Downloader** app and press the Android TV button above. Allow Downloader to install apps when the TV asks. | Offers new versions in the app |
| **Android phone** | Open this page on the phone, press the button and open the file. Allow your browser to install apps when the phone asks. This is a test build.                              | Install the newer file over it |
| **Web**           | Nothing to install. Any browser works, iPhone and Mac included.                                                                                                             | By itself                      |

**Already have the official AIOStreams app?**

- **Windows:** the installer replaces it and keeps your settings. To go back, open Settings, Desktop app and pick
  the official Stable or Nightly.
- **Android TV and phone:** this is a separate app, so you can keep both.

**"App not compatible" or "App not installed"?** Take the other file for your device:

- [Windows on Arm](https://github.com/AbinanJeya/AIOStreams/releases/download/desktop-nightly/aiostreams-desktop-win-arm64-nightly.exe), such as Snapdragon laptops
- [Android TV, 64-bit](https://github.com/AbinanJeya/AIOStreams/releases/download/android-nightly/aiostreams-tv-arm64-v8a.apk)
- [Older Android phones, 32-bit](https://github.com/AbinanJeya/AIOStreams/releases/download/android-fork/aiostreams-fork-android-armeabi-v7a.apk)

## What it adds

### AI upscaling on the PC

- **Sets itself up.** On a PC with an NVIDIA RTX card, NVIDIA's own upscaling works from the first start, and the
  app fetches the AI upscalers by itself: 1.9 GB, once, in the background. They turn on when they are ready.
  Settings, Player shows how far they are, and can stop the download.
- Four upscalers: one for anime, one for old DVDs, one for HD movies, and NVIDIA's. A PC whose `mpv.conf` has
  upscalers of its own keeps those instead, and nothing is fetched.
- An **Upscaler button** in the player to change the upscaler while watching, and U to turn it off and on.
- An **Upscaler On / Upscaler Off tag** at the top of the player, on the PC, TV, phone and web page. It says
  what really happens, so it turns off while the video is sped up.
- **Compare**, in that button's menu, shows the paused picture with and without each upscaler, on either side of
  a line to drag. Scroll to zoom in.
- The upscalers get themselves ready for the usual picture sizes while the app is open and nothing plays. A video
  that needs one sooner keeps playing meanwhile, and it turns on by itself.
- Settings for which upscaler to use for anime and which for live action. Anime is recognised by itself.
- An upscaler the PC can't keep up with comes off by itself for that video.
- AI upscaling pauses while the video is sped up, as when holding for 2x, and comes back after.

### AIOAbzamer for Android TV

- An app of its own beside the official one, which **updates itself** from this fork: an update installs once you
  leave the app, never during a video or a download.
- **Sign in from a phone** by scanning a QR code on the TV, with no typing on the remote.

### The PC upscales for the TV

- The TV pairs with a PC on the same network, which upscales video of up to 1080p with its AI, using
  the best upscaler that PC can keep up with.
- The TV player's **Upscaler button** picks any of the PC's AI upscalers, or none. Those too slow
  for the video that plays are greyed out.
- The TV starts with the original picture and changes to the upscaled one once enough is ready, without
  stopping the sound. Sound and subtitles stay the file's own. This needs Android 10 or newer.
- The PC starts on a title when its page is opened on the TV, before you press Play.
- While nobody uses the PC, it gets its upscalers ready for the usual picture sizes and times them.
- The PC makes the **whole episode** ahead of time, then the **next episode**, so that can start upscaled.
- Skipping within what is ready keeps the upscaled picture. After a skip further ahead the original plays
  for a few seconds, until the PC has caught up there.
- Upscaled video is kept on the drive with the most free space, or one picked in Settings: up to 60 GB, for
  up to a week.
- When the PC is off, asleep or too slow, the TV plays the original.

### IMDb ratings on episodes

- Each episode's thumbnail shows its rating as a badge.
- Ratings come from IMDb's own daily data through a small self-hosted service, or else from OMDb or TMDB
  with your own key.

### Favourites, Watchlist and Watched

- Three buttons: what you pressed the heart on, what you added or started, and everything you have finished. Titles move from Watchlist to Watched by themselves.
- Each has tabs for All, Movies, Shows and **Anime**, itself split into films and series and kept out of Movies and Shows.
- Watchlist posters show the percentage watched of started movies and shows, and a show's watched and total episodes, such as **11/153**. It can be sorted by that percentage.
- **Upcoming** on Home starts with your next episodes that came out in the last week (**Out now**), marks new shows and seasons, gives the time for today and tomorrow, and counts down the last week.
- Rate a movie or show 9 or higher and it joins Favourites. You can change the number or turn it off, and your ratings show on the posters. In Watched you can rate straight from the poster.

### Builds and updates

- Upstream's changes are merged about once a day and the PC app is rebuilt with them. The TV app gets them with
  this fork's next change to it.
- **Updates install by themselves**, on the PC the next time the app opens. Install Updates Automatically in
  Settings turns that off, and the app asks first. On a TV this needs Android 12 or newer, and the first
  update still asks.
- **CSS links follow their file**: CSS added by its address updates each time the app opens. Update CSS Links
  Automatically in the theme settings turns that off.
- The PC app's own updater installs this fork's builds. Its installer replaces the official app and keeps
  its settings, and Settings, Desktop app switches back to the official Stable or Nightly.
- The TV app is tried on a TV emulator before each release, skipping and the PC's upscaling included.
- An Android phone build for testing, which doesn't update itself, and the web app on
  [GitHub Pages](https://abinanjeya.github.io/AIOStreams/).

The AI upscalers need an NVIDIA RTX card with driver 580 or later and about 9 GB free while they are set up, of which
they keep about 3 GB. The app fetches them from their makers, and two of the three models are for
[non-commercial use](../packages/desktop/THIRD-PARTY.md#fetched-by-the-app) only.
[FORK.md](../FORK.md) has the technical details.

## Credits

AIOAbzamer is built on [AIOStreams](https://github.com/Viren070/AIOStreams) by Viren070 and its contributors, who
made nearly all of it. For the official app, its [documentation](https://aiostreams.org), its support, or to
[donate](https://github.com/sponsors/Viren070), go there. Please don't report this fork's problems to them. The
[official README](../README.md) is kept here too.

It does not host, store or distribute any content. It plays what the sources you configure return, and you are
responsible for complying with the laws that apply to you.
