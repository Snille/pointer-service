import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { FakeDriver, HaDriver } from '../src/drivers.js';
import { PointerService } from '../src/service.js';
import { StorageSystemImporter } from '../src/storagesystem.js';

function setup({ importer } = {}) {
  const fake = new FakeDriver();
  const service = new PointerService({ store: new Store(), drivers: { fake }, defaultDriver: 'fake', importer });
  service.savePointer({ id: 'laser-pointer-01', name: 'Pointer 1' });
  service.savePointer({ id: 'laser-pointer-02', name: 'Pointer 2' });
  service.saveTarget({ name: 'IVAR-A-H3-P2', title: 'IVAR A, shelf 3, slot 2' });
  return { service, fake };
}

test('point_at uses the preferred pointer first', async () => {
  const { service, fake } = setup();
  service.saveAim('IVAR-A-H3-P2', 'laser-pointer-02', { pan: 100, tilt: 50 });
  service.saveAim('IVAR-A-H3-P2', 'laser-pointer-01', { pan: 120, tilt: 60 });
  const r = await service.pointAt('IVAR-A-H3-P2');
  assert.deepEqual(r.pointed, [{ pointer: 'laser-pointer-02', pan: 100, tilt: 50 }]);
  assert.equal(fake.calls.length, 1);
});

test('point_at falls back to the next pointer when the first is offline', async () => {
  const { service, fake } = setup();
  service.saveAim('IVAR-A-H3-P2', 'laser-pointer-01', { pan: 120, tilt: 60 });
  service.saveAim('IVAR-A-H3-P2', 'laser-pointer-02', { pan: 100, tilt: 50 });
  fake.offline.add('laser-pointer-01');
  const r = await service.pointAt('ivar-a-h3-p2'); // Target names match without case.
  assert.equal(r.pointed[0].pointer, 'laser-pointer-02');
  assert.equal(r.skipped[0].pointer, 'laser-pointer-01');
});

test('point_at with all lights every online pointer', async () => {
  const { service } = setup();
  service.saveAim('IVAR-A-H3-P2', 'laser-pointer-01', { pan: 120, tilt: 60 });
  service.saveAim('IVAR-A-H3-P2', 'laser-pointer-02', { pan: 100, tilt: 50 });
  const r = await service.pointAt('IVAR-A-H3-P2', { all: true });
  assert.equal(r.pointed.length, 2);
});

test('point_at skips disabled pointers and fails when none can reach', async () => {
  const { service } = setup();
  service.saveAim('IVAR-A-H3-P2', 'laser-pointer-01', { pan: 120, tilt: 60 });
  service.savePointer({ id: 'laser-pointer-01', enabled: false });
  await assert.rejects(service.pointAt('IVAR-A-H3-P2'), e => e.status === 503 && e.details.skipped.length === 1);
});

test('point_at rejects unknown and untaught targets', async () => {
  const { service } = setup();
  await assert.rejects(service.pointAt('nowhere'), e => e.status === 404);
  await assert.rejects(service.pointAt('IVAR-A-H3-P2'), e => e.status === 409);
});

test('angles are checked and rounded to 0.1', async () => {
  const { service, fake } = setup();
  const r = await service.pointRaw('laser-pointer-01', 12.34, '90.86');
  assert.deepEqual(r, { pointer: 'laser-pointer-01', pan: 12.3, tilt: 90.9 });
  await assert.rejects(service.pointRaw('laser-pointer-01', 181, 0), /0 to 180/);
  await assert.rejects(service.pointRaw('laser-pointer-01', 'x', 0), /number/);
  assert.equal(fake.calls.length, 1);
});

test('saving an aim again keeps its priority unless a new one is given', () => {
  const { service } = setup();
  service.saveAim('IVAR-A-H3-P2', 'laser-pointer-01', { pan: 1, tilt: 1 });
  service.saveAim('IVAR-A-H3-P2', 'laser-pointer-02', { pan: 2, tilt: 2 });
  let t = service.saveAim('IVAR-A-H3-P2', 'laser-pointer-01', { pan: 5, tilt: 5 });
  assert.deepEqual(t.aims.map(a => [a.pointer, a.priority, a.pan]), [['laser-pointer-01', 0, 5], ['laser-pointer-02', 1, 2]]);
  t = service.saveAim('IVAR-A-H3-P2', 'laser-pointer-01', { pan: 5, tilt: 5, priority: 9 });
  assert.equal(t.aims[0].pointer, 'laser-pointer-02');
});

test('deleting a pointer deletes its aims', () => {
  const { service } = setup();
  service.saveAim('IVAR-A-H3-P2', 'laser-pointer-01', { pan: 1, tilt: 1 });
  service.deletePointer('laser-pointer-01');
  assert.equal(service.getTarget('IVAR-A-H3-P2').aims.length, 0);
});

test('laser_off turns off all enabled pointers', async () => {
  const { service, fake } = setup();
  fake.offline.add('laser-pointer-02');
  const r = await service.laserOff();
  assert.deepEqual(r.off, ['laser-pointer-01']);
  assert.equal(r.failed[0].pointer, 'laser-pointer-02');
});

test('the Storage System import adds targets and keeps aims', async () => {
  const fetch = async (url, init) => {
    assert.match(url, /\/api\/manage\/positions/);
    assert.equal(init.headers['x-api-key'], 'k');
    return Response.json({ positions: [
      { locationId: 'IVAR-A-H3-P2', location: { unit: 'IVAR A', shelf: 'Shelf 3', slot: 'Slot 2' }, boxCount: 1 },
      { locationId: 'BENCH:B:TOP:P1', location: { unit: 'Bench B' }, boxCount: 0 }
    ] });
  };
  const { service } = setup({ importer: new StorageSystemImporter({ url: 'http://storage', key: 'k', fetch }) });
  service.saveAim('IVAR-A-H3-P2', 'laser-pointer-01', { pan: 1, tilt: 1 });
  const r = await service.importStorageSystem();
  assert.deepEqual(r, { found: 2, added: 1, updated: 1 });
  assert.equal(service.getTarget('IVAR-A-H3-P2').aims.length, 1);
  assert.equal(service.getTarget('BENCH:B:TOP:P1').title, 'Bench B');
});

test('the HA driver calls the ESPHome actions and reads the laser switch', async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, body: init.body, auth: init.headers.Authorization });
    if (url.includes('/api/states/')) return Response.json({ state: 'off' });
    return Response.json([]);
  };
  const ha = new HaDriver({ url: 'http://ha:8123/', token: 't', fetch });
  const pointer = { id: 'laser-pointer-01', haDevice: 'laser_pointer_01', haEntity: 'workshop_study_laser_pointer_01' };
  await ha.move(pointer, 120, 45.5);
  await ha.off(pointer);
  const status = await ha.status(pointer);
  assert.deepEqual(calls.map(c => c.url), [
    'http://ha:8123/api/services/esphome/laser_pointer_01_point_to',
    'http://ha:8123/api/services/esphome/laser_pointer_01_laser_off',
    'http://ha:8123/api/states/switch.workshop_study_laser_pointer_01_laser'
  ]);
  assert.deepEqual(JSON.parse(calls[0].body), { pan: 120, tilt: 45.5 });
  assert.equal(calls[0].auth, 'Bearer t');
  assert.equal(status.online, true);
});

test('the HA driver reports an unavailable pointer as offline', async () => {
  const ha = new HaDriver({ url: 'http://ha', token: 't', fetch: async () => Response.json({ state: 'unavailable' }) });
  const s = await ha.status({ id: 'p', haDevice: 'p', haEntity: 'p' });
  assert.equal(s.online, false);
});

test('reverse flags are kept when left out and do not change saved angles', async () => {
  const { service, fake } = setup();
  service.savePointer({ id: 'laser-pointer-01', reversePan: true });
  service.savePointer({ id: 'laser-pointer-01', name: 'Pointer 1', reverseTilt: true });
  const p = service.store.pointer('laser-pointer-01');
  assert.equal(p.reversePan, true);
  assert.equal(p.reverseTilt, true);
  service.saveAim('IVAR-A-H3-P2', 'laser-pointer-01', { pan: 30, tilt: 140 });
  await service.pointAt('IVAR-A-H3-P2');
  assert.deepEqual(fake.state.get('laser-pointer-01'), { pan: 30, tilt: 140, laser: true });
});

test('a 0.1.0 database gets the reverse columns', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const file = join(mkdtempSync(join(tmpdir(), 'ps-')), 'old.sqlite');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE pointers (id TEXT PRIMARY KEY COLLATE NOCASE, name TEXT NOT NULL, driver TEXT NOT NULL,
    ha_device TEXT, ha_entity TEXT, host TEXT, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
    INSERT INTO pointers VALUES ('p1', 'P1', 'fake', NULL, NULL, NULL, 1, '2026-11-28');`);
  old.close();
  const store = new Store(file);
  assert.equal(store.pointer('p1').reversePan, false);
  store.close();
});

test('a controller saves aims for the target chosen in the teach UI', () => {
  const { service } = setup();
  assert.deepEqual(service.teach, { target: null, title: null, revision: 0 });
  assert.throws(() => service.saveTeachAim({ pointer: 'laser-pointer-01', pan: 10, tilt: 20 }), e => e.status === 409);
  assert.throws(() => service.selectTeachTarget({ target: 'nowhere' }), e => e.status === 404);
  assert.equal(service.selectTeachTarget({ target: 'ivar-a-h3-p2' }).target, 'IVAR-A-H3-P2');
  service.saveAim('IVAR-A-H3-P2', 'laser-pointer-02', { pan: 1, tilt: 2 });
  const r = service.saveTeachAim({ pointer: 'laser-pointer-01', pan: 12.34, tilt: 56.78 });
  assert.deepEqual(r.aim, { target: 'IVAR-A-H3-P2', pointer: 'laser-pointer-01', pan: 12.3, tilt: 56.8, priority: 1 });
  assert.equal(r.revision, 1);
  // A second save of the same pointer keeps its place in the order.
  assert.equal(service.saveTeachAim({ pointer: 'laser-pointer-01', pan: 13, tilt: 57 }).aim.priority, 1);
  assert.equal(service.teach.revision, 2);
  assert.throws(() => service.saveTeachAim({ pointer: 'missing', pan: 1, tilt: 1 }), e => e.status === 404);
  assert.equal(service.selectTeachTarget({ target: null }).target, null);
});

test('a pointer keeps its host when a save leaves it out', () => {
  const { service } = setup();
  assert.equal(service.savePointer({ id: 'laser-pointer-01', name: 'Pointer 1', host: 'pointer-1.lan' }).host, 'pointer-1.lan');
  assert.equal(service.savePointer({ id: 'laser-pointer-01', name: 'Pointer 1', reversePan: true }).host, 'pointer-1.lan');
  assert.equal(service.savePointer({ id: 'laser-pointer-01', name: 'Pointer 1', host: '' }).host, null);
});
