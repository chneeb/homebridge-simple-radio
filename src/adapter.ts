/**
 * The boundary between the HomeKit side and the AirPlay implementation. The platform and the
 * RadioManager only know this interface, so the AirPlay library can be swapped or mocked.
 */

/** Which receiver to play on, as configured. At least one field is set. */
export type TargetSelector = {
  /** mDNS name, e.g. "Living-Room" (case-insensitive exact match). */
  readonly name?: string;
  /** IP address; skips discovery. */
  readonly address?: string;
};

export type DiscoveredTarget = {
  readonly id: string;
  readonly name: string;
  readonly address: string;
  readonly model?: string;
};

/** One running stream on a receiver. */
export interface Playback {
  /**
   * Settles once playback is over for any reason: resolves after `stop()` or a normal end,
   * rejects when the stream or the AirPlay session failed. Never rejects after `stop()`.
   */
  readonly ended: Promise<void>;
  /** Stops playback and releases the session. Idempotent. */
  stop(): Promise<void>;
}

/** A request from the receiver to move on, e.g. "Hey Siri, next" or a double-tap on the HomePod. */
export type ReceiverCommand = 'next' | 'previous';

export type PlayOptions = {
  readonly signal?: AbortSignal;
  /** Called when the receiver asks this playback to skip forward or back. */
  readonly onCommand?: (command: ReceiverCommand) => void;
};

export interface AirPlayAdapter {
  /** Receivers visible on the LAN, for logging and config help. */
  discoverTargets(): Promise<DiscoveredTarget[]>;
  /**
   * Starts streaming `url` on `target`. Resolves once audio is being sent; rejects when the
   * stream or the receiver cannot be reached. Implementations should check the stream before
   * taking over the receiver, so a broken URL does not interrupt what is playing.
   */
  play(target: TargetSelector, url: string, options?: PlayOptions): Promise<Playback>;
  /** Stops everything and releases sockets. Called on Homebridge shutdown. */
  dispose(): Promise<void>;
}
