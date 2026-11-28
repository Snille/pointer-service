// Drivers move the physical pointers. Each driver has the same three calls:
//   move(pointer, pan, tilt)  aim and switch the laser on
//   off(pointer)              switch the laser off
//   status(pointer)           { online, detail }
// A pointer names its driver, so pointers on different control paths can live side by side.

export class DriverError extends Error {}

// Fake driver: no hardware, no network. It keeps the last state of each pointer in memory,
// so the API, MCP and UI can be tested without HA. Set `offline` to simulate a pointer that is down.
export class FakeDriver {
  constructor() {
    this.state = new Map();
    this.offline = new Set();
    this.calls = [];
  }

  #check(pointer) {
    if (this.offline.has(pointer.id.toLowerCase())) throw new DriverError(`${pointer.id} is offline.`);
  }

  async move(pointer, pan, tilt) {
    this.#check(pointer);
    this.calls.push({ op: 'move', pointer: pointer.id, pan, tilt });
    this.state.set(pointer.id.toLowerCase(), { pan, tilt, laser: true });
  }

  async off(pointer) {
    this.#check(pointer);
    this.calls.push({ op: 'off', pointer: pointer.id });
    const s = this.state.get(pointer.id.toLowerCase()) || { pan: 90, tilt: 90 };
    this.state.set(pointer.id.toLowerCase(), { ...s, laser: false });
  }

  async status(pointer) {
    if (this.offline.has(pointer.id.toLowerCase())) return { online: false, detail: 'Simulated offline.' };
    return { online: true, detail: 'Fake driver.', ...(this.state.get(pointer.id.toLowerCase()) || {}) };
  }
}

// Home Assistant driver: calls the ESPHome actions of the pointer through the HA REST API.
//   haDevice: the ESPHome node name in the action, e.g. laser_pointer_01 -> esphome.laser_pointer_01_point_to
//   haEntity: the entity id prefix, e.g. workshop_study_laser_pointer_01 -> switch.workshop_study_laser_pointer_01_laser
//             (used only for the online check; without it the pointer counts as online)
export class HaDriver {
  constructor({ url, token, fetch = globalThis.fetch, timeoutMs = 5000, statusTtlMs = 5000 }) {
    this.url = (url || '').replace(/\/+$/, '');
    this.token = token || '';
    this.fetch = fetch;
    this.timeoutMs = timeoutMs;
    this.statusTtlMs = statusTtlMs;
    this.cache = new Map();
  }

  get configured() { return Boolean(this.url && this.token); }

  async #request(method, path, body) {
    if (!this.configured) throw new DriverError('The HA driver needs HA_URL and HA_TOKEN.');
    let response;
    try {
      response = await this.fetch(`${this.url}${path}`, {
        method,
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (error) {
      throw new DriverError(`Home Assistant did not answer: ${error.message}`);
    }
    if (!response.ok) throw new DriverError(`Home Assistant answered ${response.status} for ${path}.`);
    return response.json().catch(() => null);
  }

  #device(pointer) {
    if (!pointer.haDevice) throw new DriverError(`${pointer.id} has no HA device name.`);
    return pointer.haDevice;
  }

  async move(pointer, pan, tilt) {
    await this.#request('POST', `/api/services/esphome/${this.#device(pointer)}_point_to`, { pan, tilt });
    this.cache.delete(pointer.id);
  }

  async off(pointer) {
    await this.#request('POST', `/api/services/esphome/${this.#device(pointer)}_laser_off`, {});
  }

  async status(pointer) {
    if (!this.configured) return { online: false, detail: 'HA_URL and HA_TOKEN are not set.' };
    if (!pointer.haEntity) return { online: true, detail: 'No HA entity set; not checked.' };
    const cached = this.cache.get(pointer.id);
    if (cached && Date.now() - cached.at < this.statusTtlMs) return cached.value;
    let value;
    try {
      const state = await this.#request('GET', `/api/states/switch.${pointer.haEntity}_laser`);
      const online = state && !['unavailable', 'unknown'].includes(state.state);
      value = { online: !!online, detail: `Laser switch is ${state?.state ?? 'missing'}.`, laser: state?.state === 'on' };
    } catch (error) {
      value = { online: false, detail: error.message };
    }
    this.cache.set(pointer.id, { at: Date.now(), value });
    return value;
  }
}
