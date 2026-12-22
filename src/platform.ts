import type { API, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig } from 'homebridge';
import type { AirPlayAdapter } from './adapter.js';
import { parseConfig, type RadioConfig } from './config.js';
import { AirPlay2Adapter } from './airplay/airplay2-adapter.js';
import { MockAirPlayAdapter } from './mock-adapter.js';
import { RadioManager } from './radio-manager.js';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';
import { StationAccessory, type StationContext } from './station-accessory.js';

export class SimpleRadioPlatform implements DynamicPlatformPlugin {
  readonly #log: Logging;
  readonly #api: API;
  readonly #config?: RadioConfig;
  readonly #cached = new Map<string, PlatformAccessory<StationContext>>();
  #adapter?: AirPlayAdapter;
  #manager?: RadioManager;

  constructor(log: Logging, rawConfig: PlatformConfig, api: API) {
    this.#log = log;
    this.#api = api;

    const { config, errors } = parseConfig(rawConfig);
    for (const e of errors) log.error(`Config: ${e}`);
    if (!config) {
      log.error('Simple Radio is not running: fix the configuration above. Cached station accessories are kept unchanged.');
      return;
    }
    this.#config = config;

    api.on('didFinishLaunching', () => this.#launch(config));
    api.on('shutdown', () => {
      // Homebridge does not wait for this; stop what we can.
      void this.#manager?.shutdown().finally(() => this.#adapter?.dispose());
    });
  }

  /** Called by Homebridge for every cached accessory before didFinishLaunching. */
  configureAccessory(accessory: PlatformAccessory): void {
    this.#cached.set(accessory.UUID, accessory as PlatformAccessory<StationContext>);
  }

  #launch(config: RadioConfig): void {
    const log = {
      info: (m: string) => this.#log.info(m),
      warn: (m: string) => this.#log.warn(m),
      error: (m: string) => this.#log.error(m),
      debug: (m: string) => this.#log.debug(m),
    };
    if (config.adapter === 'mock') {
      this.#adapter = new MockAirPlayAdapter({ log: log.info });
      this.#log.warn('Using the mock AirPlay adapter: switches work, but no audio is played.');
    } else {
      this.#adapter = new AirPlay2Adapter({ log, volume: config.volume });
      void this.#checkTarget(config);
    }

    this.#manager = new RadioManager(this.#adapter, config.target, log, config.stations);

    const wanted = new Set<string>();
    const added: PlatformAccessory<StationContext>[] = [];
    for (const station of config.stations) {
      // Derived from the station's identity, never its position, so reordering keeps accessories.
      const uuid = this.#api.hap.uuid.generate(`${PLUGIN_NAME}:${PLATFORM_NAME}:station:${station.id.toLowerCase()}`);
      wanted.add(uuid);
      let accessory = this.#cached.get(uuid);
      if (accessory) {
        accessory.displayName = station.name;
        accessory.context.stationId = station.id;
        this.#log.debug(`Restored ${station.name}`);
      } else {
        accessory = new this.#api.platformAccessory<StationContext>(station.name, uuid);
        accessory.context.stationId = station.id;
        added.push(accessory);
        this.#log.info(`Adding ${station.name}`);
      }
      new StationAccessory(this.#api, this.#log, this.#manager, accessory, station);
    }

    if (added.length) this.#api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, added);
    const kept = [...this.#cached.values()].filter(a => wanted.has(a.UUID));
    if (kept.length) this.#api.updatePlatformAccessories(kept);

    const removed = [...this.#cached.values()].filter(a => !wanted.has(a.UUID));
    if (removed.length) {
      for (const a of removed) this.#log.info(`Removing ${a.displayName} (no longer configured)`);
      this.#api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, removed);
    }

    const target = config.target.name ?? config.target.address;
    this.#log.info(`Ready: ${config.stations.length} station(s) for ${target}. Nothing plays until a switch is turned on.`);
  }

  /** Discovers receivers once at startup: warms the address cache and catches a wrong target name early. */
  async #checkTarget(config: RadioConfig): Promise<void> {
    if (config.target.address) return;
    try {
      const targets = await this.#adapter!.discoverTargets();
      const wanted = config.target.name!.toLowerCase();
      const hit = targets.find(t => t.name.toLowerCase() === wanted);
      if (hit) {
        this.#log.info(`Found ${hit.name} at ${hit.address}${hit.model ? ` (${hit.model})` : ''}`);
      } else {
        const list = targets.map(t => `"${t.name}"`).join(', ') || 'none';
        this.#log.warn(`AirPlay receiver "${config.target.name}" not found yet. Visible: ${list}. Check "target.name".`);
      }
    } catch (err) {
      this.#log.warn(`AirPlay discovery failed: ${(err as Error).message}`);
    }
  }
}
