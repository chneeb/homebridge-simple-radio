# Implementation Plan: Homebridge Simple Radio for HomePod mini

## 1. Objective

Build a small Homebridge plugin that exposes configured internet-radio
stations as HomeKit switches and plays the selected station on an Apple
HomePod mini using AirPlay 2.

The plugin should be implemented primarily in TypeScript/JavaScript and
avoid Python, OwnTone, a separate audio server, and native binaries if
the selected AirPlay implementation permits it.

### Target user experience

Example Siri commands:

-   "Hey Siri, turn on Deutschlandfunk."
-   "Hey Siri, turn on Radio Paradise."
-   "Hey Siri, turn off Radio Paradise."

Each station should appear as a switch in Apple Home. Turning a station
on starts its configured stream on the configured HomePod mini; turning
it off stops playback.

## 2. Important technical assumption to validate

The target is a **HomePod mini**, so the implementation must support the
AirPlay 2 behaviour required by that device. Do not assume that a legacy
RAOP/AirPlay 1 sender is sufficient.

Investigate `@apple-protocols` (repository and current package
documentation) as the first candidate. Before committing to it, verify:

1.  The current package actually supports acting as an AirPlay 2 audio
    sender to a HomePod mini.
2.  It supports the required pairing/authentication flow.
3.  It can stream a live HTTP internet-radio source, not only local
    files or pre-decoded PCM.
4.  It exposes a usable programmatic API for discovery, connection,
    playback, volume and stopping.
5.  Its current license, maintenance status, Node.js requirements and
    transitive dependencies are acceptable.
6.  It does not require native modules or external executables contrary
    to the project goal.

Treat these as research and proof-of-concept gates, not established
facts. If the candidate cannot reliably send audio to a HomePod mini,
evaluate alternatives before implementing the Homebridge layer.

## 3. Scope

### In scope

-   TypeScript Homebridge dynamic platform plugin.
-   Configuration of one or more AirPlay targets, initially one HomePod
    mini.
-   Configuration of multiple internet-radio stations by name and URL.
-   One HomeKit switch per station (for the configured target).
-   Start and stop playback from HomeKit/Siri.
-   Prevent concurrent stations from playing on the same target.
-   Clear logging and recoverable error handling.
-   Discovery or explicit target selection, depending on the chosen
    library's capabilities.
-   Unit tests for configuration and playback state management.
-   A standalone proof of concept before Homebridge integration.

### Out of scope for the first version

-   Apple Music, Spotify or other authenticated music services.
-   Multiroom synchronization or grouped playback.
-   AirPlay receiver implementation.
-   HomeKit media-player or Now Playing integration.
-   Playlist browsing, metadata artwork and track controls.
-   Recording or proxying radio streams.
-   Custom pairing UI.
-   Support for every AirPlay receiver. The first target is the HomePod
    mini.

## 4. Proposed architecture

``` text
Homebridge
└── SimpleRadioPlatform
    ├── Configuration validation
    ├── StationAccessory (one per station)
    │   └── HomeKit Switch service
    └── RadioManager
        ├── Target discovery / selection
        ├── Per-target playback state
        └── AirPlay 2 adapter
            ├── Pair / authenticate
            ├── Open audio session
            ├── Stream audio source
            ├── Set volume
            └── Stop / close session
```

Keep HomeKit accessory code independent of the AirPlay library.
Implement an adapter interface so the underlying library can be replaced
without rewriting the platform.

Suggested interface (adapt it to the real capabilities and semantics of
the selected library):

``` ts
interface AirPlayTarget {
  id: string;
  name: string;
}

interface AirPlayAdapter {
  discoverTargets(): Promise<AirPlayTarget[]>;
  playUrl(targetId: string, url: string): Promise<void>;
  stop(targetId: string): Promise<void>;
  setVolume(targetId: string, volume: number): Promise<void>;
  dispose(): Promise<void>;
}
```

If the library cannot play a live URL directly, determine whether it
accepts a readable PCM stream or another streaming source. Avoid adding
FFmpeg or a native decoder unless required and explicitly justified.
Document any audio decoding or transcoding dependency.

## 5. Configuration design

Use a Homebridge platform configuration similar to:

``` json
{
  "platform": "SimpleRadio",
  "name": "Simple Radio",
  "target": {
    "name": "HomePod mini"
  },
  "stations": [
    {
      "name": "Deutschlandfunk",
      "url": "https://example.invalid/dlf-stream.mp3"
    },
    {
      "name": "Radio Paradise",
      "url": "https://example.invalid/radio-paradise-stream.aac"
    }
  ]
}
```

The example URLs are placeholders, not validated station URLs.

Requirements:

-   Validate that each station has a non-empty name and a valid `http:`
    or `https:` URL.
-   Reject duplicate station names or generate stable unique accessory
    identifiers.
-   Use a stable UUID derived from the platform and station identity,
    not array position.
-   Support an optional target identifier if name matching is ambiguous.
-   Consider optional `volume` per station only if the AirPlay API
    supports it reliably.
-   Do not store pairing secrets in ordinary station configuration or
    log them.
-   Document how to pair/authenticate the HomePod mini if pairing is
    required.

The final schema should match Homebridge's platform configuration
conventions and be included in `config.schema.json`.

## 6. HomeKit behaviour

Expose each station as a standard HomeKit `Switch` service.

### Switch ON

1.  Ask the RadioManager to play the station on the configured HomePod
    mini.
2.  Stop any other station currently playing on that same target.
3.  Update internal state only when the playback operation succeeds.
4.  On failure, log a useful error and return the switch to OFF (or
    otherwise report failure consistently with Homebridge APIs).

### Switch OFF

1.  Stop playback on the target if this station is the active station.
2.  Do not stop a different station if this switch is stale or no longer
    active.
3.  Mark the switch OFF after successful stop or when playback is
    already stopped.

### State consistency

-   Only one station may be active per target.
-   Switching from station A to station B must not leave A marked ON.
-   A Homebridge restart must restore accessories but must not
    automatically start radio.
-   Handle concurrent Siri requests safely (serialize operations per
    target).
-   If playback status cannot be observed from the AirPlay library,
    document that switch state represents commands issued by this plugin
    rather than guaranteed real-world playback state.

## 7. Proof of concept (must come first)

Create a minimal standalone Node.js/TypeScript program, separate from
Homebridge.

### POC tasks

1.  Install the selected AirPlay 2 library and inspect its real exported
    API and examples.
2.  Discover the HomePod mini on the local network.
3.  Pair/authenticate using the supported documented procedure.
4.  Stream one known-good public HTTP MP3 or AAC radio URL.
5.  Confirm audio is audible on the HomePod mini.
6.  Stop playback cleanly.
7.  Repeat playback with a second station URL.
8.  Test behaviour after a network interruption or invalid stream URL.
9.  Record actual package versions, API calls, platform requirements and
    dependencies.

### POC acceptance criteria

-   HomePod mini is discovered or can be selected reliably.
-   Pairing/authentication succeeds and can be repeated after process
    restart.
-   Live radio audio plays continuously for at least 15 minutes.
-   Playback can be stopped without leaving the HomePod in a stuck
    session.
-   A second station can replace the first.
-   No Python process, external audio server or native binary is
    required, unless the plan is revised with a documented reason.

Do not proceed to full Homebridge integration until these criteria pass
or a clearly documented limitation is accepted.

## 8. Implementation phases

### Phase A --- Library and protocol validation

-   Review current `@apple-protocols` documentation, source, examples,
    license and release activity.
-   Confirm AirPlay 2 sender support specifically for HomePod mini.
-   Inspect pairing, audio-source and streaming APIs.
-   Identify all runtime dependencies.
-   Build and run the standalone POC.
-   Write a short decision note explaining the selected library and any
    compromises.

**Deliverable:** working POC and dependency/API decision.

### Phase B --- Homebridge plugin skeleton

-   Create a TypeScript Homebridge plugin project.
-   Add `package.json`, TypeScript configuration, Homebridge types and
    configuration schema.
-   Register a dynamic platform named `SimpleRadio`.
-   Validate configuration and log actionable errors.
-   Implement the AirPlay adapter boundary with a mock for tests.

**Deliverable:** plugin loads in Homebridge and exposes configured mock
station accessories.

### Phase C --- HomeKit station switches

-   Create one stable accessory per station.
-   Add a Switch service with correct `On` get/set handlers.
-   Implement per-target serialized playback operations.
-   Ensure selecting a station turns off the previously active station.
-   Ensure stopping one station does not stop another station
    accidentally.
-   Add sensible logging and error handling.

**Deliverable:** HomeKit switches work against the mocked adapter.

### Phase D --- Real AirPlay integration

-   Connect the adapter to the proven AirPlay 2 implementation.
-   Implement discovery/target selection and pairing.
-   Implement stream start, stop and optional volume.
-   Handle connection failures, timeouts and process shutdown.
-   Ensure credentials or pairing material are stored securely according
    to the library's supported mechanism.

**Deliverable:** Siri/Home app controls the HomePod mini.

### Phase E --- Reliability and release

-   Test Homebridge restart and shutdown.
-   Test invalid URLs, unreachable HomePod, stream failure and rapid
    switch toggling.
-   Test long-running playback.
-   Add unit tests and, where practical, integration tests.
-   Document installation, pairing, configuration, troubleshooting and
    limitations.
-   Publish or package the plugin with correct versioning and license
    notices.

**Deliverable:** installable plugin and user documentation.

## 9. Error handling and operational requirements

-   Never crash Homebridge because a station URL or AirPlay target is
    unavailable.
-   Use bounded connection and playback timeouts.
-   Avoid unbounded automatic reconnect loops.
-   On shutdown, stop playback sessions and release network resources
    where appropriate.
-   Avoid logging credentials, pairing keys or sensitive tokens.
-   Log station name and target name, but avoid dumping full
    authentication or protocol payloads.
-   Handle malformed URLs and unsupported codecs with clear messages.
-   Do not claim a station is playing unless the library provides
    reliable playback confirmation.

## 10. Testing checklist

### Configuration

-   [ ] Missing `stations` rejected with a helpful message.
-   [ ] Invalid URL rejected.
-   [ ] Duplicate station names handled.
-   [ ] Stable accessory UUIDs across restart and station reordering.
-   [ ] Missing or ambiguous target handled clearly.

### Playback

-   [ ] ON starts the correct station.
-   [ ] OFF stops the active station.
-   [ ] Starting station B stops station A on the same target.
-   [ ] Turning off stale station A does not stop station B.
-   [ ] Rapid ON/OFF commands are serialized.
-   [ ] Failed start leaves switch state consistent.
-   [ ] Homebridge shutdown releases the AirPlay session.

### HomePod mini / AirPlay 2

-   [ ] Discovery works on the target LAN.
-   [ ] Pairing/authentication works.
-   [ ] Live HTTP MP3 stream plays.
-   [ ] Live HTTP AAC stream plays if supported by the selected
    pipeline.
-   [ ] Long-running stream remains stable.
-   [ ] Stream replacement works.
-   [ ] Network interruption fails gracefully.
-   [ ] No unintended playback starts after Homebridge restart.

## 11. Deliverables expected from the implementing agent

1.  A working standalone AirPlay 2 proof of concept.
2.  A documented library-selection decision, including license and
    dependency review.
3.  Complete TypeScript Homebridge plugin source.
4.  `package.json`, lockfile, TypeScript configuration and Homebridge
    config schema.
5.  Unit tests and POC/integration test instructions.
6.  README with installation, pairing and example configuration.
7.  A clear list of known limitations, especially around HomePod mini
    playback state and supported stream formats.

## 12. Guidance to the implementing agent

Prioritize proving the AirPlay 2 audio path before building the
Homebridge plugin. Do not infer API names or capabilities from package
descriptions: inspect the current package exports, types, source and
examples. Prefer the smallest working dependency set, but do not
compromise HomePod mini compatibility merely to achieve zero
dependencies.

Keep the first release intentionally narrow: one HomePod mini,
configured HTTP(S) radio URLs, one HomeKit switch per station, and
reliable start/stop behaviour.
