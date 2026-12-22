# homebridge-simple-radio

Internet radio stations as HomeKit switches, played on a HomePod mini via AirPlay 2.
"Hey Siri, turn on Bayern 3."

> **Status:** plugin skeleton (Phases B and C of the [implementation plan](homebridge-simple-radio-implementation-plan.md)).
> Switches work against a **mock adapter, which plays no audio**. The AirPlay audio path is proven in [`poc/`](poc/README.md).

## Layout

| Path | Purpose |
|---|---|
| `src/config.ts` | Validates the config. Bad stations are skipped with an error; only unusable configs are fatal. |
| `src/adapter.ts` | `AirPlayAdapter` interface: the only thing the HomeKit side knows about AirPlay |
| `src/mock-adapter.ts` | Fake adapter. URLs containing `fail` fail to start, for trying out error handling. |
| `src/radio-manager.ts` | One active station per HomePod; requests are serialized |
| `src/station-accessory.ts` | One HomeKit Switch per station |
| `src/platform.ts` | Dynamic platform: stable UUIDs, restore, add and remove |
| `poc/` | Standalone AirPlay 2 / MP3 proof of concept |

## Behaviour

- Turning a station on stops the one that is playing. If several requests arrive at once, only the last one starts.
- Turning off a station that is not playing does nothing, so a stale switch never stops another station.
- If a station fails to start, the switch goes back to off and Home shows "No Response" for that request.
- If a stream ends on its own (server gone, or the HomePod taken over), its switch turns off.
- Nothing plays after a Homebridge restart.
- The accessory identity is the station's `id`, or its name if there is no `id`, so reordering stations keeps their rooms and automations. Set `id` before you rename a station.

## Configuration

```json
{
  "platform": "SimpleRadio",
  "name": "Simple Radio",
  "adapter": "mock",
  "target": { "name": "Living-Room" },
  "stations": [
    { "name": "Bayern 3", "url": "https://dispatcher.rndfnk.com/br/br3/live/mp3/mid" }
  ]
}
```

Only MP3 streams are supported. `target.address` can be used in place of or alongside `target.name`.

## Development

```sh
npm install
npm test          # config + RadioManager tests
npm run dev       # build, then run a dev Homebridge from ./dev (port 51899) with 5 test stations
```

The dev bridge can be paired from the Home app with the PIN in `dev/config.json`, so the switches can be tried for real. Unpair it when you're done.

Test stations (all MP3, verified 2026-12-22):

| Station | Stream | Format |
|---|---|---|
| Deutschlandfunk | `https://st01.sslstream.dlf.de/dlf/01/128/mp3/stream.mp3` | 128k, 48 kHz (resampled) |
| Radio Paradise | `https://stream.radioparadise.com/mp3-128` | 128k, 44.1 kHz |
| Radio Gong 96.3 | `https://radiogong-live.cast.addradio.de/radiogong/live/mp3/high` | 192k, 44.1 kHz |
| Antenne Bayern | `https://stream.antenne.de/antenne` | 128k, 44.1 kHz, bursts about 30 s on connect |
| Bayern 3 | `https://dispatcher.rndfnk.com/br/br3/live/mp3/mid` | 128k, 48 kHz (resampled) |
