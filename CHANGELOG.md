# Changelog

## Unreleased

- Docs: install from npm (Homebridge UI, terminal, Docker), checking the startup log.

## 0.1.1 (2026-12-22)

- First release on npm.

- "Hey Siri, next/previous" (or tapping the HomePod) cycles through the stations in config order.
- Fix: the HomePod no longer drops the stream after 1.5–2.5 minutes. The parent AirPlay session now sends a keepalive.

## 0.1.0 (2026-12-22)

First version.

- Internet radio stations (MP3) as HomeKit switches, played on a HomePod via AirPlay 2.
- One station at a time; switching is make-before-break, so a broken station never interrupts the current one.
- "Hey Siri, stop" (or pause) on the HomePod stops the station and turns its switch off.
- The switch turns off when a stream ends, fails or is taken over by another device.
- Renames in the Home app are kept across restarts.
- Config validation that skips bad stations, with clear log messages; configurable volume.
- Mock adapter for testing without audio.
