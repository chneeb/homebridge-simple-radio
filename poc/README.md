# AirPlay 2 POC (Phase A)

A standalone check that `@apple-protocols/airplay` can reach and stream to a HomePod mini,
with no Homebridge and no audio decoder involved.

## Setup

```sh
cd poc
npm install
```

Needs Node ≥ 20.3. Library versions are pinned to `1.0.0-beta.2`.

## Step 1: discovery

```sh
npm run discover            # receivers, model, pairing requirement, PTP support
npm run discover -- --txt   # plus raw TXT records and the decoded feature flags
```

A HomePod mini reports model `AudioAccessory5,1`.

## Step 2: sine tone

Start with the silent and quiet variants:

```sh
npm run tone -- --target Living-Room --seconds 5 --volume=-30 --amplitude 0      # silent: digital silence, whole pipeline
npm run tone -- --target Living-Room --seconds 3 --volume=-30 --amplitude 0.05   # quiet 3 s tone
npm run tone -- --target Living-Room
npm run tone -- --address 192.168.1.50 --seconds 60 --freq 330 --volume=-30
npm run tone -- --target Living-Room --ptp    # experimental PTP timing instead of NTP
```

| Option | Default | Meaning |
|---|---|---|
| `--target`, `-t` | | Substring of the receiver's name, host or address |
| `--address`, `-a` | | Connect directly and skip discovery |
| `--seconds`, `-s` | 20 | Length of the tone; the source then ends, which tests the normal TEARDOWN path |
| `--freq`, `-f` | 440 | Tone frequency in Hz |
| `--volume`, `-v` | -25 | Stream volume in dB. -30 is the quietest audible level; anything lower is mute. Negative values need `=`, as in `--volume=-30` |
| `--amplitude` | 0.3 | Signal level, 0 to 1. 0 sends digital silence |
| `--ptp` | off | Use the library's experimental PTP master |

Ctrl+C stops early (press it twice to force-quit).

## Results

- 2026-12-22: silent run to Living-Room (HomePod mini, 192.168.1.50). Discovery took about 4 s, transient pairing and connect about 0.75 s, stream setup about 1.1 s. 625 packets, 0 retransmit requests, 0% loss, normal end and session close. `supportsUrlPlayback` is false, which confirms the decode-and-stream approach. Nothing has been listened to yet.
- 2026-12-22: radio dry runs, 20 s each. Deutschlandfunk sends **48 kHz** even though its `ice-audio-info` header says 44100, so it is resampled. Radio Paradise is 44.1 kHz and bursts about 10 s on connect (this caused a 6 s skip with the earlier 8 s cap, now fixed). No underruns, no decode errors. In the WAV analysis, DLF peaks at -5 dBFS with no clicks or gaps. Radio Paradise has loud mastering (2 clipped samples) and some large jumps, which are percussion transients, not artefacts.
- 2026-12-22: silent radio run (DLF, gain 0) to Living-Room. The ~0.4 s prebuffer after SETUP was accepted, 1202 RTP packets were sent with 0 retransmits and 0% loss, and the stop closed the session cleanly.

## Step 3: MP3 radio

Pipeline: `fetch` → `mpg123-decoder` (WASM, no native code) → linear resampler to 44.1 kHz →
s16be stereo → FIFO → `streamAudio()`. Code is in `src/radio/`.

```sh
# No HomePod: decode and pace in real time, write a WAV to check with headphones
npm run radio -- --station dlf --dry-run --seconds 20 --wav /tmp/dlf.wav

# Silent stream to the HomePod (gain 0), then quiet
npm run radio -- --station dlf --target Living-Room --volume=-30 --gain 0
npm run radio -- --station dlf --target Living-Room --volume=-30 --gain 0.2

# Any MP3 URL, until Ctrl+C
npm run radio -- --url https://stream.radioparadise.com/mp3-128 --target Living-Room --seconds 0
```

Built-in stations: `dlf` (Deutschlandfunk) and `paradise` (Radio Paradise 128k MP3).

Buffering behaviour:
- Up to 2 s of prebuffer before the first packet. Most servers send a burst of about 10 s on connect, so the buffer usually sits at 5–10 s after that.
- The cap is 20 s. Above it, the oldest audio is cut back to 10 s, which covers clock drift between the station and this machine.
- `readFrames()` never waits, because the sender paces itself by wall clock. On an underrun it plays silence until 1 s is buffered again. If no data arrives for 15 s, the source fails.
- Streams that aren't MP3 (AAC, Ogg, playlists) are rejected with a clear message.

The stream is opened and prebuffered **before** the AirPlay session, so a broken URL fails in
about 0.2 s without interrupting whatever the HomePod is playing. Connecting to the receiver times out after 10 s.

Unit tests (FIFO, resampler): `npm test`.

### Failure-case testing

`npm run flaky-proxy` relays a real stream and then misbehaves after `after` seconds:

```sh
node --import tsx src/tools/flaky-proxy.ts &   # run node directly so `kill %1` stops it
npm run radio -- --address 192.168.1.50 --gain 0 --url "http://127.0.0.1:8765/?mode=stall&after=6"   # or mode=close / mode=reset
```

- 2026-12-22: silent failure cases, all against Living-Room with gain 0:

  | Case | Result |
  |---|---|
  | DNS failure | Fails in 0.1 s: `getaddrinfo ENOTFOUND …`. HomePod not contacted. |
  | HTTP 404 | `Server answered 404`. HomePod not contacted. |
  | AAC stream (`audio/aac`) | Rejected in 0.25 s with "only MP3 streams are supported". |
  | HTML page | Rejected as `text/html`. |
  | Server stalls mid-stream | Buffer plays out, then silence, then fails after 15 s with no data. Session closed cleanly. |
  | Server closes mid-stream | Buffer plays out, then the stream ends normally (exit 0). |
  | Connection reset mid-stream | Buffer plays out (6 s), then fails with `other side closed`. |
  | Receiver refuses (127.0.0.1) | `ECONNREFUSED` immediately. |
  | Receiver never answers (192.0.2.1) | "receiver did not answer within 10s". |
  | Normal run afterwards | 25 s, 0% loss, clean stop. The HomePod was not left stuck. |

  Bugs found and fixed along the way: a reset discarded buffered audio; DNS errors only said "fetch failed"; an unanswered connect hung for about 30 s and ignored stop; broken URLs took over the HomePod before failing. Also: **`connect()`'s `signal` is the session's lifetime signal, not a handshake timeout.** Aborting it later kills a running stream.

## What to record

- [ ] Discovery finds the HomePod mini reliably.
- [ ] Connecting without credentials (transient pairing) works, including after a restart.
- [ ] The tone is audible, with no dropouts or pitch problems.
- [ ] The packet stats show little or no loss and few retransmits.
- [ ] Both stop paths (natural end and Ctrl+C) leave the HomePod usable from the iPhone or Siri right away.
- [ ] A second run right after the first works.
- [ ] Radio is audible and sounds right, including the resampled DLF stream.
- [ ] 15+ minutes of radio with no underruns (watch `underruns`, `dropped`, `loss`).
- [ ] Switching stations: stop one run and start another right away.
- [x] Failures: invalid URL, AAC URL, and network failures mid-stream (simulated with the flaky proxy).
- [ ] Whether NTP is enough, or whether `--ptp` is needed. The library says production streams use NTP.
