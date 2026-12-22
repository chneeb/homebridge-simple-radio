import type { API, CharacteristicValue, Logging, PlatformAccessory, Service } from 'homebridge';
import type { StationConfig } from './config.js';
import type { RadioManager } from './radio-manager.js';

export type StationContext = {
  stationId: string;
  /** The config name last pushed to Home; a rename in the Home app is kept until this changes. */
  nameFromConfig?: string;
};

/** One station as a HomeKit Switch. */
export class StationAccessory {
  readonly #api: API;
  readonly #log: Logging;
  readonly #manager: RadioManager;
  readonly #service: Service;
  #station: StationConfig;

  constructor(api: API, log: Logging, manager: RadioManager, accessory: PlatformAccessory<StationContext>, station: StationConfig) {
    this.#api = api;
    this.#log = log;
    this.#manager = manager;
    this.#station = station;
    const { Service, Characteristic } = api.hap;

    accessory.getService(Service.AccessoryInformation)!
      .setCharacteristic(Characteristic.Manufacturer, 'Simple Radio')
      .setCharacteristic(Characteristic.Model, 'Internet Radio Station')
      .setCharacteristic(Characteristic.SerialNumber, station.id);

    this.#service = accessory.getService(Service.Switch) ?? accessory.addService(Service.Switch, station.name);
    this.#service.setCharacteristic(Characteristic.Name, station.name);
    // ConfiguredName is what Home shows and Siri matches. Push the config name only for a new
    // accessory or when the name in the config changed, so a rename in the Home app survives
    // restarts.
    if (!this.#service.testCharacteristic(Characteristic.ConfiguredName)) {
      this.#service.addOptionalCharacteristic(Characteristic.ConfiguredName);
    }
    if (accessory.context.nameFromConfig !== station.name) {
      this.#service.setCharacteristic(Characteristic.ConfiguredName, station.name);
      accessory.context.nameFromConfig = station.name;
    }

    this.#service.getCharacteristic(Characteristic.On)
      .onGet(() => this.#isOn())
      .onSet(value => this.#set(value));

    manager.on('change', () => this.#publish());
  }

  update(station: StationConfig): void {
    this.#station = station;
  }

  #isOn(): boolean {
    return this.#manager.activeStationId === this.#station.id;
  }

  async #set(value: CharacteristicValue): Promise<void> {
    const on = value === true || value === 1;
    try {
      if (on) await this.#manager.start(this.#station);
      else await this.#manager.stop(this.#station.id);
    } catch (err) {
      this.#log.error(`Could not ${on ? 'start' : 'stop'} ${this.#station.name}: ${(err as Error).message}`);
      // Report the real state shortly after the failed write, so Home flips the switch back.
      setImmediate(() => this.#publish());
      throw new this.#api.hap.HapStatusError(this.#api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
    // A start skipped because a newer one came in leaves this switch off: tell Home.
    if (on !== this.#isOn()) setImmediate(() => this.#publish());
  }

  #publish(): void {
    this.#service.updateCharacteristic(this.#api.hap.Characteristic.On, this.#isOn());
  }
}
