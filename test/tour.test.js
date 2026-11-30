import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { FakeDriver } from '../src/drivers.js';
import { PointerService } from '../src/service.js';

// A clock that runs timers only when the test says so.
function manualClock() {
  const timers = new Map(); let next = 1;
  return {
    setTimeout(fn, ms) { const id = next++; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    get pending() { return [...timers.values()]; },
    async tick() {
      const [id, timer] = timers.entries().next().value ?? [];
      if (!id) return false;
      timers.delete(id); await timer.fn(); return true;
    }
  };
}

function setup(tour) {
  const fake = new FakeDriver(); const clock = manualClock();
  const service = new PointerService({ store: new Store(), drivers: { fake }, defaultDriver: 'fake', tour, clock });
  service.savePointer({ id: 'p1' });
  for (const [name, pan] of [['A', 10], ['B', 20], ['C', 30]]) {
    service.saveTarget({ name }); service.saveAim(name, 'p1', { pan, tilt: 90 });
  }
  service.saveTarget({ name: 'UNTAUGHT' });
  const pans = () => fake.calls.filter(c => c.op === 'move').map(c => c.pan);
  return { service, fake, clock, pans };
}

async function runAll(clock) { while (await clock.tick()); }

test('a tour shows each place in turn, two rounds, and ends on the first', async () => {
  const { service, clock, pans } = setup();
  const r = await service.pointAtTargets(['A', 'B']);
  assert.deepEqual(pans(), [10]);
  assert.deepEqual(r.tour, { targets: ['A', 'B'], seconds: 3, rounds: 2, steps: 5, skipped: [] });
  assert.equal(clock.pending[0].ms, 3000);
  await runAll(clock);
  assert.deepEqual(pans(), [10, 20, 10, 20, 10]);
  assert.equal(service.touring, false);
});

test('tour seconds and rounds come from the settings or the request', async () => {
  const { service, clock, pans } = setup({ seconds: '5', rounds: '1' });
  await service.pointAtTargets(['A', 'B', 'C']);
  assert.equal(clock.pending[0].ms, 5000);
  await runAll(clock);
  assert.deepEqual(pans(), [10, 20, 30, 10]);
  await service.pointAtTargets(['A', 'B'], { seconds: 1.5, rounds: 3 });
  assert.equal(clock.pending[0].ms, 1500);
  await runAll(clock);
  assert.deepEqual(pans().slice(4), [10, 20, 10, 20, 10, 20, 10]);
});

test('one place, a repeated place or zero rounds points once and starts no tour', async () => {
  const { service, clock, pans } = setup();
  assert.equal((await service.pointAtTargets(['A', 'a'])).tour.steps, 1);
  assert.equal((await service.pointAtTargets(['A', 'B'], { rounds: 0 })).tour.steps, 1);
  assert.equal(clock.pending.length, 0);
  assert.deepEqual(pans(), [10, 10]);
});

test('untaught and unknown places are left out of the tour', async () => {
  const { service, clock, pans } = setup();
  const r = await service.pointAtTargets(['UNTAUGHT', 'B', 'nowhere', 'C'], { rounds: 1 });
  assert.deepEqual(r.tour.targets, ['B', 'C']);
  assert.equal(r.tour.skipped.length, 2);
  await runAll(clock);
  assert.deepEqual(pans(), [20, 30, 20]);
  await assert.rejects(service.pointAtTargets(['UNTAUGHT']), e => e.status === 409);
  await assert.rejects(service.pointAtTargets(['nowhere']), e => e.status === 404);
});

test('a new point, raw move or laser off ends a running tour', async () => {
  for (const interrupt of [s => s.pointAt('C'), s => s.pointRaw('p1', 45, 45), s => s.laserOff()]) {
    const { service, clock } = setup();
    await service.pointAtTargets(['A', 'B']);
    await clock.tick();
    await interrupt(service);
    assert.equal(service.touring, false);
    assert.equal(clock.pending.length, 0);
  }
});

test('a new tour replaces the old one', async () => {
  const { service, clock, pans } = setup();
  await service.pointAtTargets(['A', 'B']);
  await service.pointAtTargets(['C', 'B'], { rounds: 1 });
  assert.equal(clock.pending.length, 1);
  await runAll(clock);
  assert.deepEqual(pans(), [10, 30, 20, 30]);
});

test('tour input is checked', async () => {
  const { service } = setup();
  await assert.rejects(service.pointAtTargets([]), e => e.status === 400);
  await assert.rejects(service.pointAtTargets('A'), e => e.status === 400);
  await assert.rejects(service.pointAtTargets(['A', 'B'], { seconds: 0.1 }), e => e.status === 400);
  await assert.rejects(service.pointAtTargets(['A', 'B'], { rounds: 1.5 }), e => e.status === 400);
  assert.throws(() => setup({ seconds: 'abc' }), e => e.status === 400);
});

test('tour settings saved from the web UI win over the environment and survive a restart', async () => {
  const store = new Store();
  const make = () => new PointerService({ store, drivers: { fake: new FakeDriver() }, defaultDriver: 'fake', tour: { seconds: '3', rounds: '2' }, clock: manualClock() });
  const service = make();
  assert.deepEqual(service.tour, { seconds: 3, rounds: 2 });
  assert.deepEqual(service.saveTour({ seconds: 5 }), { seconds: 5, rounds: 2 });
  assert.deepEqual(service.saveTour({ rounds: 0 }), { seconds: 5, rounds: 0 });
  assert.deepEqual(make().tour, { seconds: 5, rounds: 0 });
  assert.throws(() => service.saveTour({ seconds: 100 }), e => e.status === 400);
  assert.throws(() => service.saveTour({ rounds: -1 }), e => e.status === 400);
  assert.deepEqual(service.tour, { seconds: 5, rounds: 0 });
});
