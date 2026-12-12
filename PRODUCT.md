# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Tauri: web interface (HTML/CSS/JS) in a Rust shell, shipped as a macOS desktop app. Confirmed by the user. The first deliverable is a clickable design mock in static HTML/CSS/JS; the Tauri shell and audio code come later.

## Users

People who use a Mac every day for calls and listening. They are tired of apps such as Telegram changing the microphone level on their own, and of adjusting the output volume by hand when they switch devices. (Audience inferred from the user's own use case; not separately confirmed.)

## Product Purpose

A macOS app that keeps the microphone level and the output volume where the user wants them. Confirmed scope, in the user's words and choices:

- Per-app rules. For each app (the user's example: Telegram) the user chooses what MicKeeper controls: Microphone, Sound, or both. With neither chosen, MicKeeper does nothing for that app.
- Microphone: keep the input level at a set value (example: always 100% in Telegram) for as long as the rule applies, even if the app tries to change it.
- Sound: while the app is running, keep the Mac's overall output volume at a set level. Decided by the user on 2026-12-12: overall Mac volume, not the app's own volume.
- A Sound / Microphone switch so the user picks which of the two to adjust by hand.
- Output volume profiles per output device, a cap on maximum volume, and schedules by time of day (chosen earlier in the session).

Success: the microphone stays at the chosen level during calls without the user touching it.

## Operating Context

A regular macOS app window (with a Dock icon), not a menu bar popover. Confirmed by the user.

## Capabilities and Constraints

- Undecided: which rule wins when two running apps both set the Mac volume (the mock takes the first in the list).
- Decided by the user on 2026-12-12: the microphone rule applies only while the app is actually using the microphone (a call, a voice message). While the app is merely open, MicKeeper does not touch the microphone. MicKeeper runs in the background to watch for this.
- Confirmed by the user on 2026-12-12: only apps the user added to MicKeeper trigger anything. When any other app uses the microphone, MicKeeper does nothing. When the chosen app stops using the microphone, the level returns to what it was before.
- Known limit to state honestly in the product: macOS has one input level per microphone, not per app, so while a chosen app holds the level, any other app recording at the same moment gets that level too.
- Undecided: whether the Sound rule should follow the same trigger (the mock still applies it while the app is open).
- Requested by the user on 2026-12-12: a menu bar icon with a small panel (levels, active rule, pause, open window) and a launch-at-login setting; closing the window keeps MicKeeper running.
- Requested by the user on 2026-12-12: a hearing health feature. Built as "Hearing care": a daily allowance of loud listening (defaults, chosen by Claude and not yet confirmed: above 70% volume, 60 minutes a day, then held at 50% until the next day, headphones only). It counts by volume setting while sound is playing; it cannot measure decibels and must say so.
- The real app lives in `src/` (window) and `src-tauri/` (Rust: CoreAudio, rules, menu bar, autostart); `mock/` is the earlier design mock.
- Undecided: interface language(s).

## Brand Commitments

- Name: MicKeeper, confirmed by the user.
- Look chosen by the user on 2026-12-12: "Graphite", a native-feeling dark ground with one warm orange accent (#ff8a3d) and the system font. Rejected earlier the same day: a light teal "tide chart" look (boring and dry), and a soot-black look with a lime, then light-blue accent and Funnel fonts (colour scheme did not fit).

## Evidence on Hand

None. No logo, screenshots, copy, user data or testimonials exist. Do not fabricate any.

## Product Principles

1. The current state is always visible: which device or microphone, what level, and which rule set it.
2. Automation is never a surprise: every automatic change is explainable and can be overridden by hand.
3. Setup is quick: a useful profile in under a minute.
