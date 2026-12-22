# homebridge-simple-radio

Internet radio stations as HomeKit switches, played on a HomePod mini via AirPlay 2.

> "Hey Siri, turn on Bayern 3." · "Hey Siri, stop."

**Status: early version.** Tested on one HomePod mini. It builds on the beta `@apple-protocols/airplay` library
(pinned exactly), so expect rough edges.

Each configured station shows up in the Home app as a switch. Turning one on streams that station
to your HomePod; turning on another switches over; turning it off (or saying "Hey Siri, stop")
stops it. Everything runs inside Homebridge in Node.js: no Python, no separate audio server, no
native binaries.

## Requirements

- **Homebridge 2.x** on **Node.js 22.20+ or 24**.
- An **AirPlay 2 HomePod** on the **same network** as Homebridge. Tested on a HomePod mini.
  Discovery uses mDNS (Bonjour), so it must reach the Homebridge host.
- **MP3 streams.** AAC, Ogg and playlist URLs (`.m3u`, `.pls`) are not supported in this version.
- On the HomePod, in Home app → HomePod settings → **Allow Speaker & TV Access**:
  "Everyone" or "Anyone on the Same Network". No pairing or PIN is needed, the same as an iPhone on your network.

### Network notes

- **Docker:** run the Homebridge container with `network_mode: host`, or discovery and the audio
  stream will not work.
- **Firewall on the Homebridge host:** the HomePod connects back over UDP, for timing and for
  requests to resend lost audio. Allow incoming UDP from the HomePod's address. Outgoing TCP to port 7000 and
  HTTP(S) to the radio stations must be allowed.
- Bandwidth: one radio stream in (128–192 kbit/s) and uncompressed audio out on the LAN (~1.4 Mbit/s).

## Installation

The plugin is on npm as [`homebridge-simple-radio`](https://www.npmjs.com/package/homebridge-simple-radio).

**Homebridge UI** (also in Docker): **Plugins** → search for `homebridge-simple-radio` → **Install**, then
restart Homebridge. Search for the full package name: shorter searches may not list the plugin yet.

**Terminal** (the UI's terminal, `>_` in the top menu, works in Docker too):

```sh
hb-service add homebridge-simple-radio
```

If there is no `hb-service` (some Docker setups), run `cd /homebridge && npm install homebridge-simple-radio`
instead. Restart Homebridge afterwards (UI: ⋮ → Restart).

Then set the HomePod and the stations (see [Configuration](#configuration)). The switches appear on your
existing Homebridge bridge in the Home app: there is nothing new to pair.

### From source

```sh
git clone https://github.com/chneeb/homebridge-simple-radio.git && cd homebridge-simple-radio
npm install
npm pack            # builds, tests and writes homebridge-simple-radio-<version>.tgz
```

Install the file with `hb-service add /path/to/homebridge-simple-radio-<version>.tgz`, or in Docker
copy it into the mounted config folder and run `npm install ./homebridge-simple-radio-<version>.tgz`
in `/homebridge`.

## Configuration

In the Homebridge UI, open **Plugins → Simple Radio → Settings** and fill in the form. Or open the
JSON config editor and add this block to the `"platforms"` array:

```json
{
  "platform": "SimpleRadio",
  "name": "Simple Radio",
  "volume": 35,
  "target": { "name": "Living-Room" },
  "stations": [
    { "name": "Radio Gong", "url": "https://radiogong-live.cast.addradio.de/radiogong/live/mp3/high" },
    { "name": "egoFM", "url": "https://streams.egofm.de/egoFM-hq" },
    { "name": "Bayern 3", "url": "https://dispatcher.rndfnk.com/br/br3/live/mp3/mid" }
  ]
}
```

| Option | Required | Description |
|---|---|---|
| `target.name` | yes* | The HomePod's AirPlay name, e.g. `Living-Room`. At startup the log lists the receivers it can see if the name doesn't match. |
| `target.address` | yes* | The HomePod's IP address. Skips discovery; useful if the name is ambiguous or mDNS is blocked. Give it a fixed DHCP lease. |
| `stations[].name` | yes | Shown in Home and used by Siri. Names that are easy to say work best ("Radio Gong", not "Radio Gong 96.3"). |
| `stations[].url` | yes | An `http://` or `https://` **MP3** stream URL |
| `stations[].id` | no | Stable identity for the switch. Set it before renaming a station in the config to keep its room, scenes and automations. |
| `volume` | no | 0–100, default 35. The HomePod volume when a station starts; 0 mutes. |
| `adapter` | no | `airplay` (default) or `mock`. `mock` plays nothing and is for testing. |

\* `target.name` or `target.address`, or both.

**Finding stream URLs:** the station's website often lists them under "Webradio" or
"Stream-URL". [radio-browser.info](https://www.radio-browser.info) lists many stations with their
direct URLs; pick an MP3 one. A URL is right if it starts playing in a browser tab or VLC.

After saving, restart Homebridge. The log should show:

```
[Simple Radio] Ready: 3 station(s) for Living-Room. Nothing plays until a switch is turned on.
[Simple Radio] Found Living-Room at 192.168.1.50 (AudioAccessory5,1)
```

A warning instead of the "Found" line means the HomePod wasn't found: check the name, or in Docker the
host network mode.

## Using it

- **Home app:** tap a station's switch. Only one station plays at a time. Turning on another
  station switches over, and the previous switch turns off by itself.
- **Siri:** "Hey Siri, turn on Bayern 3" / "turn off Bayern 3". On the HomePod, **"Hey Siri,
  stop"** also works (in German, "Hey Siri, aus"). Say "turn on", not "play": "play Bayern 3"
  makes Siri use its own radio service.
- **Next/previous station:** "Hey Siri, next" / "previous" (or a double/triple tap on the HomePod)
  moves through the stations in config order and wraps around at the ends.
- **Renaming:** renaming a switch in the Home app sticks; the plugin won't overwrite it.
- **Automations and scenes:** stations are ordinary switches, e.g. "Bayern 3 on at 7:00".
- After a Homebridge restart, nothing plays until a switch is turned on.

## Troubleshooting

| Symptom | What to check |
|---|---|
| `AirPlay receiver "…" not found. Visible receivers: …` | Use one of the listed names in `target.name`, or set `target.address`. If the list is empty, mDNS doesn't reach Homebridge: check Docker `network_mode: host` and the VLAN. |
| `… did not answer within 10s` | The HomePod is off or unreachable, or "Allow Speaker & TV Access" is restricted. |
| `Unsupported stream type "audio/aac"` (or `text/html`, `mpegurl`) | Not an MP3 stream, or a playlist or web page. Find the station's direct MP3 URL. |
| `Server answered 404` / `Could not connect: … ENOTFOUND` | The stream URL is wrong or has changed. Stations move their streams occasionally. |
| `Stream stalled: no data for 15s` | The station or your internet connection dropped. The switch turns off; turn it on again. |
| Switch flips back off right after turning on, with "No Response" | Starting failed; the log line just before it says why. |
| `the HomePod ended the session` | Another device started AirPlay or music on the HomePod. Expected. |
| Plays, but no sound | Check `volume`, the HomePod's own volume, and that the station is actually an MP3 stream. |

Run Homebridge in debug mode (`-D`, or the UI's "Homebridge Debug Mode" setting) for detailed AirPlay and stream logs.

## Known limitations

- **The switch shows what the plugin started, not guaranteed playback.** It turns off when the stream ends
  for any reason the plugin can see: stop, error, another device taking over, or "Hey Siri, stop".
- **MP3 only.** 48 kHz streams are resampled to 44.1 kHz with a simple linear resampler. Fine for
  radio, but not audiophile quality.
- **One HomePod per plugin instance.** No multi-room or stereo-pair grouping.
- **About 2 s to start, about 2.5 s to switch** (stream buffering and AirPlay setup).
- **No now-playing info or artwork** on the HomePod. The AirPlay library can't send it on AirPlay 2 streams yet.
- If a station's server closes the stream, the plugin does not reconnect automatically.
- Built on `@apple-protocols/airplay` **1.0.0-beta.2**, a beta. Versions are pinned exactly.

## Third-party software

| Package | License | Notes |
|---|---|---|
| [`@apple-protocols/airplay`, `@apple-protocols/core`](https://github.com/basmilius/apple-protocols) | MIT | AirPlay 2 sender |
| [`mpg123-decoder`](https://github.com/eshaz/wasm-audio-decoders) | MIT | MP3 decoding. It embeds [mpg123](https://www.mpg123.de) (LGPL-2.1) compiled to WebAssembly. It is installed as a separate npm dependency, not bundled in this package. |
| `@wasm-audio-decoders/common`, `simple-yenc` | MIT | Dependencies of `mpg123-decoder` |
| `@eshaz/web-worker` | Apache-2.0 | Dependency of `mpg123-decoder` |

---

## Development

| Path | Purpose |
|---|---|
| `src/config.ts` | Config validation. Bad stations are skipped with an error; only unusable configs are fatal. |
| `src/adapter.ts` | `AirPlayAdapter` interface: the only thing the HomeKit side knows about AirPlay |
| `src/airplay/airplay2-adapter.ts` | Real adapter: MP3 stream → PCM → HomePod, plus HomePod pause/stop commands |
| `src/airplay/mp3-radio-source.ts` | HTTP MP3 → `mpg123-decoder` (WASM) → 44.1 kHz s16be with buffering |
| `src/mock-adapter.ts` | Fake adapter. URLs containing `fail` fail to start. |
| `src/radio-manager.ts` | One active station per HomePod: serialized, make-before-break switching |
| `src/station-accessory.ts` | One HomeKit Switch per station |
| `src/platform.ts` | Dynamic platform: stable UUIDs, restore, add and remove |
| `scripts/airplay-smoke.ts` | End-to-end check against a real HomePod, silent by default |
| `poc/` | Original standalone AirPlay 2 / MP3 proof of concept, with failure-case tools |
| `dev/config.example.json` | Config for a local dev bridge: copy to `dev/config.json` (git-ignored) and set your own bridge `username` and `pin` |

```sh
npm install
npm test                                                       # unit tests
cp dev/config.example.json dev/config.json                     # once; then adjust target, username and pin
npm run dev                                                    # build + dev Homebridge from ./dev (port 51899)
node --import tsx scripts/airplay-smoke.ts Living-Room            # silent real-hardware check
node --import tsx scripts/airplay-smoke.ts Living-Room --gain 0.2 # audible, quiet
npm pack                                                       # build + homebridge-simple-radio-<version>.tgz
```

How it behaves internally:
- Switching is make-before-break. The new stream is opened and buffered before the HomePod is
  touched, and the old station is stopped only after the new one is playing. A broken station
  never interrupts the current one.
- Requests are serialized per HomePod. If several starts are queued, only the last one runs. Turning off a station that isn't
  playing does nothing.
- "Hey Siri, stop" doesn't stop AirPlay audio on the HomePod. It sends the sender a media command
  (`sendMediaRemoteCommand`, value `paus`), which the plugin treats as stop. Commands are
  taken from the library's log sink, because it keeps an audio session's event channel private.
  Pauses in the first 3 s of a stream are ignored, because the HomePod sends one by itself on takeover.
- The accessory identity is the station's `id`, or its name if there is no `id`. The config name is only pushed to Home for new
  accessories or when it changes.

Test streams (all MP3, verified 2026-12-22). The example dev config uses Radio Gong 96.3, egoFM and Bayern 3;
the others are used by `poc/` and the smoke test. Notes for working on the code with Claude Code are in `CLAUDE.md`.

| Station | Stream | Format |
|---|---|---|
| Deutschlandfunk | `https://st01.sslstream.dlf.de/dlf/01/128/mp3/stream.mp3` | 128k, 48 kHz (resampled) |
| Radio Paradise | `https://stream.radioparadise.com/mp3-128` | 128k, 44.1 kHz |
| Radio Gong 96.3 | `https://radiogong-live.cast.addradio.de/radiogong/live/mp3/high` | 192k, 44.1 kHz |
| Antenne Bayern | `https://stream.antenne.de/antenne` | 128k, 44.1 kHz, bursts about 30 s on connect |
| egoFM | `https://streams.egofm.de/egoFM-hq` | 44.1 kHz, redirects to `cast.egofm.de`, bursts about 10 s on connect |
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

Long-run test (2026-12-22, audible, dev bridge): Bayern 3 played for 15+ minutes with no drop, underrun or stall, with the
parent-session keepalive in place. Before that fix, the HomePod closed the stream after 97 s and 156 s.
