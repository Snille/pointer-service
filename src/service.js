import { InputError, object, text, identifier, angle, bool, integer } from './validation.js';
import { DriverError } from './drivers.js';

// The core logic. The REST API, MCP and the web UI all go through this class.
export class PointerService {
  #tour = null;
  // Counts saves from a hardware controller, so the web UI knows when to reload.
  #teachRevision = 0;

  // tour: the defaults for how long a tour shows each target and how many rounds it makes
  // (from the environment). Values saved in the web UI win over them. clock is replaceable so
  // tests do not wait.
  constructor({ store, drivers, defaultDriver = 'ha', importer = null, tour = {}, clock = globalThis }) {
    this.store = store;
    this.drivers = drivers;
    this.defaultDriver = defaultDriver;
    this.importer = importer;
    this.tourDefaults = { seconds: tourSeconds(tour.seconds, 'tour seconds', 3), rounds: tourRounds(tour.rounds, 'tour rounds', 2) };
    this.clock = clock;
  }

  get tour() {
    const saved = this.store.setting('tour') || {};
    return { seconds: saved.seconds ?? this.tourDefaults.seconds, rounds: saved.rounds ?? this.tourDefaults.rounds };
  }

  // Saves the tour settings from the web UI. A field that is left out keeps its value.
  saveTour(input) {
    object(input);
    const now = this.tour;
    const tour = { seconds: tourSeconds(input.seconds, 'seconds', now.seconds), rounds: tourRounds(input.rounds, 'rounds', now.rounds) };
    this.store.saveSetting('tour', tour);
    return tour;
  }

  // A new point, raw move or laser off ends a running tour.
  #stopTour() {
    if (this.#tour) this.clock.clearTimeout(this.#tour.timer);
    this.#tour = null;
  }

  #driver(pointer) {
    const driver = this.drivers[pointer.driver];
    if (!driver) throw new InputError(`Pointer ${pointer.id} uses an unknown driver "${pointer.driver}".`, 500);
    return driver;
  }

  #pointer(id) {
    const pointer = this.store.pointer(identifier(id, 'pointer'));
    if (!pointer) throw new InputError(`Unknown pointer "${id}". Call list_pointers for valid ids.`, 404);
    return pointer;
  }

  async #status(pointer) {
    if (!pointer.enabled) return { online: false, detail: 'Disabled.' };
    try { return await this.#driver(pointer).status(pointer); }
    catch (error) { return { online: false, detail: error.message }; }
  }

  async listPointers({ status = true } = {}) {
    const pointers = this.store.pointers();
    if (!status) return pointers;
    return Promise.all(pointers.map(async p => ({ ...p, status: await this.#status(p) })));
  }

  savePointer(input) {
    object(input);
    const driver = text(input.driver, 'driver', { optional: true }) || this.defaultDriver;
    if (!this.drivers[driver]) throw new InputError(`driver must be one of: ${Object.keys(this.drivers).join(', ')}.`);
    const id = identifier(input.id, 'id');
    const old = this.store.pointer(id);
    // reversePan / reverseTilt only flip the controls in the teach UI. Saved angles stay servo angles.
    // A field that is left out keeps its old value.
    return this.store.savePointer({
      id,
      name: text(input.name, 'name', { optional: true }) || id,
      driver,
      haDevice: input.haDevice ? identifier(input.haDevice, 'haDevice') : undefined,
      haEntity: input.haEntity ? identifier(input.haEntity, 'haEntity') : undefined,
      // The pointer's own address on the LAN, for a hardware controller that talks to it directly.
      // Left out keeps the old value; an empty string clears it.
      host: input.host === undefined ? old?.host ?? undefined : text(input.host, 'host', { optional: true }),
      enabled: bool(input.enabled, 'enabled', true),
      reversePan: bool(input.reversePan, 'reversePan', old?.reversePan ?? false),
      reverseTilt: bool(input.reverseTilt, 'reverseTilt', old?.reverseTilt ?? false)
    });
  }

  deletePointer(id) {
    if (!this.store.deletePointer(identifier(id, 'pointer'))) throw new InputError(`Unknown pointer "${id}".`, 404);
    return { deleted: id };
  }

  listTargets(query) {
    const q = text(query, 'query', { optional: true })?.toLowerCase();
    const targets = this.store.targets();
    return q ? targets.filter(t => t.name.toLowerCase().includes(q) || t.title?.toLowerCase().includes(q)) : targets;
  }

  getTarget(name) {
    const target = this.store.target(text(name, 'target'));
    if (!target) throw new InputError(`Unknown target "${name}". Call list_targets for valid names.`, 404);
    return target;
  }

  saveTarget(input) {
    object(input);
    return this.store.saveTarget({ name: text(input.name, 'name'), title: text(input.title, 'title', { optional: true }) });
  }

  deleteTarget(name) {
    if (!this.store.deleteTarget(text(name, 'target'))) throw new InputError(`Unknown target "${name}".`, 404);
    return { deleted: name };
  }

  saveAim(targetName, pointerId, input) {
    object(input);
    const target = this.getTarget(targetName);
    const pointer = this.#pointer(pointerId);
    return this.store.saveAim({
      target: target.name, pointer: pointer.id,
      pan: angle(input.pan, 'pan'), tilt: angle(input.tilt, 'tilt'),
      priority: integer(input.priority, 'priority', undefined)
    });
  }

  deleteAim(targetName, pointerId) {
    const target = this.getTarget(targetName);
    if (!this.store.deleteAim(target.name, identifier(pointerId, 'pointer'))) throw new InputError('This target has no aim for that pointer.', 404);
    return this.store.target(target.name);
  }

  // The target chosen in the teach UI. A hardware controller saves its aims there.
  get teach() {
    const name = this.store.setting('teach')?.target;
    const target = name ? this.store.target(name) : null;
    return { target: target?.name ?? null, title: target?.title ?? null, revision: this.#teachRevision };
  }

  selectTeachTarget(input) {
    object(input);
    const name = text(input.target, 'target', { optional: true });
    this.store.saveSetting('teach', { target: name ? this.getTarget(name).name : null });
    return this.teach;
  }

  // Saves an aim for the target chosen in the teach UI. The order of existing aims is kept.
  saveTeachAim(input) {
    object(input);
    const { target } = this.teach;
    if (!target) throw new InputError('No target is chosen in the teach UI.', 409);
    const saved = this.saveAim(target, input.pointer, { pan: input.pan, tilt: input.tilt });
    this.#teachRevision += 1;
    const aim = saved.aims.find(a => a.pointer.toLowerCase() === String(input.pointer).toLowerCase());
    return { target: saved.name, title: saved.title, aim, revision: this.#teachRevision };
  }

  // Points at a target with the first online pointer in the target's preferred order.
  // With all = true, every online pointer that has an aim lights the target.
  async pointAt(name, { all = false } = {}) {
    this.#stopTour();
    return this.#pointOnce(name, all);
  }

  // Points at several targets in turn: each one for `seconds`, the whole list `rounds` times,
  // then back to the first, where the dot stays. Unknown or untaught targets are left out.
  // The call answers after the first point; the rest runs in the background.
  async pointAtTargets(names, { all = false, seconds, rounds } = {}) {
    if (!Array.isArray(names) || !names.length || names.length > 20) throw new InputError('targets must be a list of 1 to 20 names.');
    const wanted = [];
    for (const name of names) {
      const value = text(name, 'target');
      if (!wanted.some(w => w.toLowerCase() === value.toLowerCase())) wanted.push(value);
    }
    const each = tourSeconds(seconds, 'seconds', this.tour.seconds), times = tourRounds(rounds, 'rounds', this.tour.rounds);
    this.#stopTour();
    const left = [];
    const usable = wanted.filter(name => {
      const target = this.store.target(name);
      if (target?.aims.length) return true;
      left.push({ target: name, reason: target ? 'No aims yet.' : 'Unknown target.' });
      return false;
    });
    // With nothing usable, the first name gives the usual 404 or 409.
    const first = await this.#pointOnce(usable[0] ?? wanted[0], all);
    const order = usable.length > 1 && times > 0 ? [...Array.from({ length: times }, () => usable).flat().slice(1), usable[0]] : [];
    if (order.length) this.#runTour(order, each * 1000, all);
    return { ...first, tour: { targets: usable, seconds: each, rounds: order.length ? times : 0, steps: order.length + 1, skipped: left } };
  }

  #runTour(order, ms, all) {
    const tour = { timer: null };
    this.#tour = tour;
    const step = index => {
      tour.timer = this.clock.setTimeout(async () => {
        if (this.#tour !== tour) return;
        // One place that cannot be reached does not end the tour.
        try { await this.#pointOnce(order[index], all); }
        catch (error) { if (!(error instanceof InputError)) console.error('Tour step failed:', error); }
        if (this.#tour !== tour) return;
        if (index + 1 < order.length) step(index + 1);
        else this.#tour = null;
      }, ms);
    };
    step(0);
  }

  get touring() { return this.#tour !== null; }

  async #pointOnce(name, all) {
    const target = this.getTarget(name);
    if (!target.aims.length) throw new InputError(`Target "${target.name}" has no aims yet. Teach it in the web UI first.`, 409);
    const pointed = [], skipped = [];
    for (const aim of target.aims) {
      if (pointed.length && !all) break;
      const pointer = this.store.pointer(aim.pointer);
      const status = await this.#status(pointer);
      if (!status.online) { skipped.push({ pointer: pointer.id, reason: status.detail }); continue; }
      try {
        await this.#driver(pointer).move(pointer, aim.pan, aim.tilt);
        pointed.push({ pointer: pointer.id, pan: aim.pan, tilt: aim.tilt });
      } catch (error) {
        if (!(error instanceof DriverError)) throw error;
        skipped.push({ pointer: pointer.id, reason: error.message });
      }
    }
    const result = { target: target.name, title: target.title, pointed, skipped };
    if (!pointed.length) throw Object.assign(new InputError(`No pointer could reach "${target.name}".`, 503), { details: result });
    return result;
  }

  async pointRaw(pointerId, pan, tilt) {
    const pointer = this.#pointer(pointerId);
    if (!pointer.enabled) throw new InputError(`Pointer ${pointer.id} is disabled.`, 409);
    const a = angle(pan, 'pan'), b = angle(tilt, 'tilt');
    this.#stopTour();
    await this.#run(() => this.#driver(pointer).move(pointer, a, b));
    return { pointer: pointer.id, pan: a, tilt: b };
  }

  // Turns one laser off, or every enabled pointer's laser when no pointer is given.
  async laserOff(pointerId) {
    this.#stopTour();
    const pointers = pointerId ? [this.#pointer(pointerId)] : this.store.pointers().filter(p => p.enabled);
    const off = [], failed = [];
    for (const pointer of pointers) {
      try { await this.#driver(pointer).off(pointer); off.push(pointer.id); }
      catch (error) {
        if (!(error instanceof DriverError)) throw error;
        failed.push({ pointer: pointer.id, reason: error.message });
      }
    }
    if (pointerId && failed.length) throw new InputError(failed[0].reason, 503);
    return { off, failed };
  }

  async importStorageSystem() {
    if (!this.importer) throw new InputError('Storage System import is not configured. Set STORAGESYSTEM_URL.', 503);
    const locations = await this.#run(() => this.importer.locations());
    const added = this.store.importTargets(locations, 'storagesystem');
    return { found: locations.length, added, updated: locations.length - added };
  }

  async #run(work) {
    try { return await work(); }
    catch (error) {
      if (error instanceof DriverError) throw new InputError(error.message, 503);
      throw error;
    }
  }
}

// Tour settings: seconds per target 0.5-60, rounds 0-10. Strings come from the environment.
function tourSeconds(value, name, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = typeof value === 'string' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number) || number < 0.5 || number > 60) throw new InputError(`${name} must be a number from 0.5 to 60.`);
  return Math.round(number * 10) / 10;
}

function tourRounds(value, name, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = typeof value === 'string' ? Number(value) : value;
  if (!Number.isInteger(number) || number < 0 || number > 10) throw new InputError(`${name} must be a whole number from 0 to 10.`);
  return number;
}
