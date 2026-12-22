# homebridge-simple-radio

Internet radio stations as HomeKit switches, played on a HomePod mini via AirPlay 2.
"Hey Siri, turn on Bayern 3."

> **Status:** the real AirPlay 2 adapter is implemented and passes a silent end-to-end test on a HomePod mini.
> Not yet done: a listening test and a long-running test. See the [implementation plan](homebridge-simple-radio-implementation-plan.md) and [`poc/`](poc/README.md).

## Layout

| Path | Purpose |
|---|---|
| `src/config.ts` | Validates the config. Bad stations are skipped with an error; only unusable configs are fatal. |
| `src/adapter.ts` | `AirPlayAdapter` interface: the only thing the HomeKit side knows about AirPlay |
| `src/airplay/airplay2-adapter.ts` | Real adapter: MP3 stream → PCM → HomePod via `@apple-protocols/airplay` |
| `src/airplay/mp3-radio-source.ts` | HTTP MP3 → `mpg123-decoder` (WASM) → 44.1 kHz s16be with buffering |
| `src/mock-adapter.ts` | Fake adapter. URLs containing `fail` fail to start, for trying out error handling. |
| `scripts/airplay-smoke.ts` | End-to-end check against a real HomePod, silent by default |
| `src/radio-manager.ts` | One active station per HomePod; requests are serialized |
| `src/station-accessory.ts` | One HomeKit Switch per station |
| `src/platform.ts` | Dynamic platform: stable UUIDs, restore, add and remove |
| `poc/` | Standalone AirPlay 2 / MP3 proof of concept |

## Behaviour

- Switching stations starts the new one first, then stops the old one. A station that fails to start (bad URL, server down) leaves the current one playing.
- If several requests arrive at once, only the last one starts.
- Turning off a station that is not playing does nothing, so a stale switch never stops another station.
- If a station fails to start, the switch goes back to off and Home shows "No Response" for that request.
- If a stream ends on its own (server gone, or the HomePod taken over), its switch turns off.
- "Hey Siri, stop" or "pause" on the HomePod (or pause in Control Center) stops the station and turns its switch off. Verified with English "stop" and German "aus"; Siri sends the same command in any language. The HomePod doesn't stop AirPlay audio itself; it sends the sender a pause command, which the plugin treats as stop. Pause commands in a stream's first 3 s are ignored, because the HomePod sends one by itself on takeover.
- Renaming a station in the Home app sticks across restarts. The config name is only pushed to Home when a station is first added, or when its name in the config changes.
- Nothing plays after a Homebridge restart.
- The accessory identity is the station's `id`, or its name if there is no `id`, so reordering stations keeps their rooms and automations. Set `id` before you rename a station.

## Configuration

```json
{
  "platform": "SimpleRadio",
  "name": "Simple Radio",
  "adapter": "airplay",
  "volume": 35,
  "target": { "name": "Living-Room" },
  "stations": [
    { "name": "Bayern 3", "url": "https://dispatcher.rndfnk.com/br/br3/live/mp3/mid" }
  ]
}
```

Only MP3 streams are supported. `target.address` can be used in place of or alongside `target.name`.
`volume` (0–100, default 35) is the HomePod volume set when a station starts, mapped onto AirPlay's -30…0 dB range. 0 mutes.
`adapter` defaults to `airplay`; `mock` plays nothing.

No pairing is needed: the plugin uses AirPlay's transient pairing, like an iPhone on the same network.
If the HomePod's "Allow Speaker & TV Access" setting is restricted, set it to "Anyone on the Same Network".

## Development

```sh
npm install
npm test          # config + RadioManager tests
npm run dev       # build, then run a dev Homebridge from ./dev (port 51899): 3 stations, AirPlay adapter at volume 25
node --import tsx scripts/airplay-smoke.ts Living-Room            # silent real-hardware check
node --import tsx scripts/airplay-smoke.ts Living-Room --gain 0.2 # audible, quiet
```

The dev bridge can be paired from the Home app with the PIN in `dev/config.json`, so the switches can be tried for real. Unpair it when you're done.

Test streams (all MP3, verified 2026-12-22). The dev bridge uses the last three; Deutschlandfunk and Radio Paradise are used by `poc/` and the smoke test:

| Station | Stream | Format |
|---|---|---|
| Deutschlandfunk | `https://st01.sslstream.dlf.de/dlf/01/128/mp3/stream.mp3` | 128k, 48 kHz (resampled) |
| Radio Paradise | `https://stream.radioparadise.com/mp3-128` | 128k, 44.1 kHz |
| Radio Gong 96.3 | `https://radiogong-live.cast.addradio.de/radiogong/live/mp3/high` | 192k, 44.1 kHz |
| Antenne Bayern | `https://stream.antenne.de/antenne` | 128k, 44.1 kHz, bursts about 30 s on connect |
| Bayern 3 | `https://dispatcher.rndfnk.com/br/br3/live/mp3/mid` | 128k, 48 kHz (resampled) |

## Measured on a HomePod mini (2026-12-22, silent test)

| | Time |
|---|---|
| Start a station (cached address) | 1.6–2.2 s |
| Switch stations | 2.5–2.6 s |
| Broken URL rejected (current station keeps playing) | 0.1–0.15 s |
| Stop | about 10 ms |
| Discovery (first start, or after an address change) | about 4 s extra |

While switching, the library logs a few "Stream behind schedule" warnings for the outgoing stream. The new session's handshake briefly blocks the event loop. They are harmless, because the HomePod buffers about 2 s, and steady playback produces none.
