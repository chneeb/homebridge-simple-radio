# Changelog

## 0.1.0 (2026-12-22)

First version.

- Internet radio stations (MP3) as HomeKit switches, played on a HomePod via AirPlay 2.
- One station at a time; switching is make-before-break, so a broken station never interrupts the current one.
- "Hey Siri, stop" (or pause) on the HomePod stops the station and turns its switch off.
- The switch turns off when a stream ends, fails or is taken over by another device.
- Renames in the Home app are kept across restarts.
- Config validation that skips bad stations, with clear log messages; configurable volume.
- Mock adapter for testing without audio.
