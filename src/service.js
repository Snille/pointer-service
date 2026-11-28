import { InputError, object, text, identifier, angle, bool, integer } from './validation.js';
import { DriverError } from './drivers.js';

// The core logic. The REST API, MCP and the web UI all go through this class.
export class PointerService {
  constructor({ store, drivers, defaultDriver = 'ha', importer = null }) {
    this.store = store;
    this.drivers = drivers;
    this.defaultDriver = defaultDriver;
    this.importer = importer;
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
      host: text(input.host, 'host', { optional: true }),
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

  // Points at a target with the first online pointer in the target's preferred order.
  // With all = true, every online pointer that has an aim lights the target.
  async pointAt(name, { all = false } = {}) {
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
    await this.#run(() => this.#driver(pointer).move(pointer, a, b));
    return { pointer: pointer.id, pan: a, tilt: b };
  }

  // Turns one laser off, or every enabled pointer's laser when no pointer is given.
  async laserOff(pointerId) {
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
