import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, buildService } from '../src/server.js';

async function start(env = {}) {
  const service = buildService({ POINTER_DB: ':memory:', POINTER_DRIVER: 'fake', ...env });
  const server = createApp(service, env).listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: res.status, data: res.status === 202 ? null : await res.json().catch(() => null) };
  };
  return { service, call, close: () => new Promise(r => server.close(r)) };
}

test('REST: teach a target and point at it', async t => {
  const app = await start();
  t.after(app.close);
  assert.equal((await app.call('GET', '/healthz')).data.ok, true);
  assert.equal((await app.call('POST', '/api/pointers', { id: 'laser-pointer-01' })).status, 201);
  assert.equal((await app.call('POST', '/api/targets', { name: 'lodstation' })).status, 201);
  const saved = await app.call('PUT', '/api/targets/lodstation/aims/laser-pointer-01', { pan: 100, tilt: 40 });
  assert.equal(saved.data.aims[0].pan, 100);
  const pointed = await app.call('POST', '/api/point-at', { target: 'lodstation' });
  assert.equal(pointed.data.pointed[0].pointer, 'laser-pointer-01');
  assert.equal((await app.call('POST', '/api/targets', { name: 'CABINET:K:H1:P2' })).status, 201);
  assert.equal((await app.call('GET', `/api/targets/${encodeURIComponent('CABINET:K:H1:P2')}`)).data.name, 'CABINET:K:H1:P2');
  assert.equal((await app.call('POST', '/api/point-at', { target: 'missing' })).status, 404);
  assert.equal((await app.call('POST', '/api/point-raw', { pointer: 'laser-pointer-01', pan: 200, tilt: 0 })).status, 400);
  assert.equal((await app.call('POST', '/api/import/storagesystem')).status, 503);
});

test('REST: targets starts a tour with the tour settings from the environment', async t => {
  const app = await start({ POINTER_TOUR_SECONDS: '4', POINTER_TOUR_ROUNDS: '1' });
  t.after(app.close);
  assert.deepEqual((await app.call('GET', '/api/info')).data.tour, { seconds: 4, rounds: 1 });
  await app.call('POST', '/api/pointers', { id: 'p1' });
  for (const name of ['A', 'B']) {
    await app.call('POST', '/api/targets', { name });
    await app.call('PUT', `/api/targets/${name}/aims/p1`, { pan: 90, tilt: 90 });
  }
  const pointed = await app.call('POST', '/api/point-at', { targets: ['A', 'B'] });
  assert.equal(pointed.data.target, 'A');
  assert.deepEqual(pointed.data.tour, { targets: ['A', 'B'], seconds: 4, rounds: 1, steps: 3, skipped: [] });
  assert.equal(app.service.touring, true);
  await app.call('POST', '/api/laser-off', {});
  assert.equal(app.service.touring, false);
  assert.equal((await app.call('POST', '/api/point-at', { targets: [] })).status, 400);
  assert.deepEqual((await app.call('GET', '/api/settings/tour')).data, { seconds: 4, rounds: 1 });
  assert.deepEqual((await app.call('PUT', '/api/settings/tour', { seconds: 2.5, rounds: 3 })).data, { seconds: 2.5, rounds: 3 });
  assert.deepEqual((await app.call('GET', '/api/info')).data.tour, { seconds: 2.5, rounds: 3 });
  assert.equal((await app.call('PUT', '/api/settings/tour', { rounds: 11 })).status, 400);
  assert.equal((await app.call('GET', '/api/settings/other')).status, 404);
  const toured = await app.call('POST', '/api/point-at', { targets: ['A', 'B'] });
  assert.equal(toured.data.tour.seconds, 2.5);
  await app.call('POST', '/api/laser-off', {});
});

test('REST: another site cannot drive the lasers', async t => {
  const app = await start();
  t.after(app.close);
  assert.equal((await app.call('POST', '/api/laser-off', {}, { Origin: 'http://evil.example' })).status, 403);
});

test('REST and MCP need the key when POINTER_API_KEY is set', async t => {
  const app = await start({ POINTER_API_KEY: 'secret' });
  t.after(app.close);
  assert.equal((await app.call('GET', '/api/targets')).status, 401);
  assert.equal((await app.call('GET', '/api/targets', undefined, { 'x-api-key': 'secret' })).status, 200);
  assert.equal((await app.call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
  assert.equal((await app.call('GET', '/healthz')).status, 200);
});

test('MCP: initialize, list tools and point', async t => {
  const app = await start();
  t.after(app.close);
  await app.call('POST', '/api/pointers', { id: 'p1' });
  await app.call('POST', '/api/targets', { name: 'skattkista' });
  await app.call('PUT', '/api/targets/skattkista/aims/p1', { pan: 10, tilt: 20 });
  const init = await app.call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(init.data.result.protocolVersion, '2025-06-18');
  assert.equal((await app.call('POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const list = await app.call('POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(list.data.result.tools.map(x => x.name), ['list_targets', 'list_pointers', 'point_at', 'point_raw', 'laser_off']);
  const point = await app.call('POST', '/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'point_at', arguments: { target: 'skattkista' } } });
  assert.equal(point.data.result.structuredContent.pointed[0].pan, 10);
  const bad = await app.call('POST', '/mcp', { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'point_at', arguments: { target: 'nope' } } });
  assert.equal(bad.data.result.isError, true);
  assert.match(bad.data.result.content[0].text, /Unknown target/);
});

test('REST: the teach target and a controller save', async t => {
  const app = await start();
  t.after(app.close);
  await app.call('POST', '/api/pointers', { id: 'p1' });
  await app.call('POST', '/api/targets', { name: 'lodstation' });
  assert.equal((await app.call('POST', '/api/teach/save', { pointer: 'p1', pan: 1, tilt: 2 })).status, 409);
  assert.equal((await app.call('PUT', '/api/teach', { target: 'lodstation' })).data.target, 'lodstation');
  const saved = await app.call('POST', '/api/teach/save', { pointer: 'p1', pan: 100.25, tilt: 40 });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.aim.pan, 100.3);
  assert.equal((await app.call('GET', '/api/teach')).data.revision, 1);
  assert.equal((await app.call('POST', '/api/teach/other', {})).status, 404);
});
