# MicKeeper

A small Mac app that keeps your microphone level and volume where you want them.

Some apps quietly change the microphone level during a call. MicKeeper watches for the apps you choose and holds the level you set for as long as that app is actually using the microphone. It also looks after the Mac's volume: per-device rules, a schedule, a ceiling, and a guard for your hearing.

It runs in the background from the menu bar. Built with [Tauri 2](https://tauri.app): a Rust backend that talks to CoreAudio, and a plain HTML, CSS and JavaScript window.

> Early version. It builds and runs, but it has not been tested widely. See [Status](#status).

## What it does

- **Per-app microphone level.** Add an app, switch on Microphone and pick a level, for example 100% for Telegram. While that app is recording, the level is held there, even if the app tries to move it. When the app stops, the previous level comes back. An app that is merely open is left alone.
- **Per-app volume.** Switch on Sound for an app to set the Mac's overall volume while that app is open.
- **Devices.** For each output (headphones, speakers, a display) choose: follow the schedule, use a fixed volume, or leave it unchanged. A new device starts as "leave unchanged".
- **Schedule.** Split the day into blocks, each with its own volume.
- **Limit.** A maximum volume per output. The volume keys stop there too.
- **Hearing care.** A daily allowance of loud listening on headphones. When it is used up, the volume is lowered until the next day. On by default; one switch on the main screen turns it off.
- **History.** Every change MicKeeper made, and why.
- **Menu bar.** Current levels, pause and resume, open the window, quit. Closing the window does not quit the app. Launch at login is an option in Settings.

Only the apps you add trigger anything. MicKeeper does not record audio and does not need microphone permission; it only reads and sets levels.

## Good to know

- macOS has one input level per microphone, not one per app. While a chosen app holds the level, any other app recording at the same moment gets that level too.
- Hearing care counts time by the volume setting while sound is playing. It cannot measure real loudness in decibels, so treat it as a sensible guard, not a medical measurement.
- Some devices have no software volume control (certain USB microphones and HDMI outputs). MicKeeper says so and leaves them alone.

## Requirements

- macOS 14.2 or later. Finding out which app is using the microphone relies on a CoreAudio API added in macOS 14.
- To build: [Rust](https://rustup.rs) (stable), Node.js 18 or later, and the Xcode Command Line Tools.

## Build and run

```bash
npm install
```

Run in development:

```bash
npm run dev
```

Build the app:

```bash
npm run build
```

The result is `src-tauri/target/release/bundle/macos/MicKeeper.app`. Copy it to Applications to use it day to day.

The build is not signed or notarised. It runs on the Mac that built it; on another Mac, Gatekeeper will block the first launch until you allow it in System Settings.

## Project layout

| Path | What is there |
| --- | --- |
| `src/` | The window: `index.html`, `app.css`, `app.js`. No framework, no bundler. |
| `src-tauri/src/audio.rs` | CoreAudio: default devices, volume, which processes are recording. |
| `src-tauri/src/engine.rs` | The rules: what each level should be right now, and why. Settings and history. |
| `src-tauri/src/main.rs` | App setup, commands for the window, menu bar item, launch at login. |
| `mock/` | The earlier clickable design mock, with sample data only. |
| `PRODUCT.md` | Product decisions and open questions. |

Settings are stored in `~/Library/Application Support/app.mickeeper.desktop/config.json`.

## How it works

A background thread wakes a few times a second. Each pass it reads the default input and output devices and their levels, asks CoreAudio which processes are recording, works out which rule applies, and sets a level only when something needs to change. The window and the menu bar are told when the state changes.

## Status

Working: reading and setting levels, saving settings, the window, the menu bar item, the release build.

Not yet verified on a real call: holding the microphone level while Telegram or another app records. Hearing care lowering the volume after the allowance, and launch at login, are also untested.

Open questions:

- Which rule wins when two chosen apps both set the Mac's volume. Today the first in the list wins.
- Whether the Sound rule should apply only during a call, like the microphone rule, rather than whenever the app is open.
- Volume changes are instant. A gentle ramp between schedule blocks is not built yet.
