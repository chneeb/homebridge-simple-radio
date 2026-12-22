# CLAUDE.md

Homebridge plugin: internet radio stations (MP3) as HomeKit switches, played on a HomePod over AirPlay 2.
TypeScript only, ESM. No Python, no OwnTone, no native binaries. User docs, file map and test streams are in
`README.md` (see "Development"). This file covers what a dev session needs beyond that.

## Commands

```sh
npm install
npm run typecheck && npm test      # node:test via tsx; tests in test/*.test.ts
npm run build                      # tsc -p tsconfig.build.json -> dist/
npm pack                           # prepack runs build + test
```

## Dev bridge (a real Homebridge you pair with the Home app)

- Config: `dev/config.json` (git-ignored; create it from `dev/config.example.json`). Bridge name
  "Simple Radio Dev", port 51899. Set your own `bridge.username` (MAC-like) and `bridge.pin`.
  `adapter: "mock"` plays nothing (URLs containing `fail` fail) for UI-only tests; `"airplay"` is the real thing.
- Run it in the background in debug mode, with the log in the scratchpad:
  `npm run build --silent && exec node node_modules/homebridge/bin/homebridge.js -D -I -U ./dev -P . > <scratchpad>/hb-live.log 2>&1`
  Rebuild and restart after code or config changes (stop the background task first). A restart stops whatever is playing:
  tell the user first, since someone may be listening.
- Ready when the log shows `[Simple Radio] Ready: …` and `Found <HomePod> at <ip>`. Wait for those lines before saying so.
- Pairing: the user scans the QR from the terminal. Take the `X-HM://…` setup URI from the Homebridge log and render it
  as text with the `qrcode` package (`QR.toString(uri, {type: 'utf8'})`, installed in the scratchpad, not the project).
  Send text, not an image. If the dev bridge was removed from the Home app, delete `dev/persist/` and `dev/accessories/`
  (after asking) to pair again with a fresh identity, or change `bridge.username`.
- Watching the log live (strip ANSI colors first): filter on the `[Simple Radio]` prefix (it is `[SimpleRadio]` if the
  platform has no `name`) and on `Starting|Switching|Stopping|stopped|HomePod asked|Receiver asked|closed the connection|stopped answering|keepalive failing`.
  Expected noise, not errors: `Stream behind schedule` during a switch (handshake crypto blocks the event loop), and
  `Cannot write to a disconnected connection` when an old session is torn down.

## Testing against a real HomePod

- Default to silent: people in the house may be asleep. `scripts/airplay-smoke.ts <HomePod name>` (gain 0 by default;
  `--gain 0.2` is audible but quiet), `scripts/long-run.ts` for long runs with full library logging. Ask before anything audible.
- `poc/` is a standalone package (`cd poc && npm install`): `npm run radio -- --url … --dry-run --seconds 12` decodes a stream
  without any HomePod. Use it to check a new station URL (must be MP3; DLF and Bayern 3 are 48 kHz and get resampled).
  `poc/src/tools/flaky-proxy.ts` simulates stalls/closes/resets; start it with `node` directly and kill it by PID.

## AirPlay library: rules and workarounds

- `@apple-protocols/airplay` and `@apple-protocols/core` are betas, pinned exactly. Upgrade deliberately and re-test on hardware.
- Don't hand-build AirPlay 2 protocol features the library lacks (e.g. now-playing metadata). Wait for library support.
- Workarounds in `src/airplay/airplay2-adapter.ts`, both candidates for upstream issues:
  1. Parent-session keepalive: `connect()`'s session sends nothing after setup, and the HomePod closes it after 1.5–2.5 min,
     killing the child audio session. We `POST /feedback` on it every 2 s.
  2. Receiver commands (pause/stop, next `nitm`/4, previous) are only visible in the library's log sink
     (`"Received command:"` entries); the event channel is private. A library update can break this.
- `connect()`'s `signal` is the session lifetime, not a connect timeout: use a separate controller + timer.

## Parked: now-playing info (researched 2026-12-22)

Showing station/song on the HomePod and in Control Center. Parked until `@apple-protocols/airplay` supports it.

- **Library gap (1.0.0-beta.2):** `setMetadata`/`setArtwork` exist only for AirPlay 1 (`/raop`, DAAP via `SET_PARAMETER`).
  For AirPlay 2, `ControlChannel.setParameter` sends text parameters only. Metadata would have to go over the audio
  session's connection with the current RTP time, but `AudioPlayback` keeps both private (public: `ended`, `signal`,
  `stats`, `stop()`). Needed upstream: roughly `playback.setMetadata({title, artist, album})` and `playback.setArtwork(image)`.
- **Unverified:** whether a HomePod shows DAAP metadata on an AirPlay 2 stream, or needs MediaRemote (MRP), which is a much bigger job.
- **Our side, once supported:** request ICY metadata (`Icy-MetaData: 1`), strip it before the MP3 decoder, parse the title,
  and delay it by the playback buffer (up to 20 s). Radio Gong, egoFM and Bayern 3 all return `icy-metaint`; whether
  they send real song titles is unchecked.
- **Next step:** feature request at https://github.com/basmilius/apple-protocols, along with the two workarounds above.
  Nothing has been filed yet; the user reviews drafts before anything is posted.

## Repository hygiene (public repo, published on npm)

- No personal data in commits: no real names, emails, home IPs, MAC addresses, device names of family members,
  HomeKit PINs. Use `192.168.1.50` in examples. Commits use the GitHub noreply address (set in the local git config).
- Releases: bump `version` with `npm version <x.y.z> --no-git-tag-version`, move CHANGELOG "Unreleased" to the version,
  run `npm publish --dry-run`. The user runs `npm publish` (npm 2FA). After publishing, the Homebridge UI finds the plugin
  by its full name before npm's search index catches up.
