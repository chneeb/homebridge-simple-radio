# AirPlay 2 POC (Phase A, steps 1–2)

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

```sh
npm run tone -- --target Living-Room
npm run tone -- --address 192.168.1.50 --seconds 60 --freq 330 --volume -30
npm run tone -- --target Living-Room --ptp    # experimental PTP timing instead of NTP
```

| Option | Default | Meaning |
|---|---|---|
| `--target`, `-t` | | Substring of the receiver's name, host or address |
| `--address`, `-a` | | Connect directly and skip discovery |
| `--seconds`, `-s` | 20 | Length of the tone; the source then ends, which tests the normal TEARDOWN path |
| `--freq`, `-f` | 440 | Tone frequency in Hz |
| `--volume`, `-v` | -25 | Stream volume in dB (-144 to 0) |
| `--ptp` | off | Use the library's experimental PTP master |

Ctrl+C stops early (press it twice to force-quit).

## What to record

- [ ] Discovery finds the HomePod mini reliably.
- [ ] Connecting without credentials (transient pairing) works, including after a restart.
- [ ] The tone is audible, with no dropouts or pitch problems.
- [ ] The packet stats show little or no loss and few retransmits.
- [ ] Both stop paths (natural end and Ctrl+C) leave the HomePod usable from the iPhone or Siri right away.
- [ ] A second run right after the first works.
- [ ] Whether NTP is enough, or whether `--ptp` is needed. The library says production streams use NTP.
