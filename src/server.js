import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from './store.js';
import { FakeDriver, HaDriver } from './drivers.js';
import { StorageSystemImporter } from './storagesystem.js';
import { PointerService } from './service.js';
import { handleMcp } from './mcp.js';
import { InputError } from './validation.js';

export const version = readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim();

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
  ['/favicon.ico', ['favicon.ico', 'image/x-icon']],
  ['/apple-touch-icon.png', ['apple-touch-icon.png', 'image/png']]
]);
// Snille's WebUI Kit (web/kit/, copied with the kit's tools/copy_kit.py): every file whose type is known.
const kitTypes = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '': 'text/plain; charset=utf-8' };
const kitRoot = fileURLToPath(new URL('../web/kit/', import.meta.url));
for (const file of readdirSync(kitRoot, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())) {
  const name = relative(kitRoot, join(file.parentPath, file.name)).split(sep).join('/');
  const type = kitTypes[extname(name)];
  if (type) assets.set(`/kit/${name}`, [`kit/${name}`, type]);
}

function equal(a, b) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function body(req, limit = 64 * 1024) {
  let size = 0; const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new InputError('The request body is too large.', 413);
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch { throw new InputError('The body is not valid JSON.'); }
}

export function buildService(env = process.env, { fetch = globalThis.fetch } = {}) {
  const store = new Store(env.POINTER_DB || './data/pointer-service.sqlite');
  const drivers = {
    fake: new FakeDriver(),
    ha: new HaDriver({ url: env.HA_URL, token: env.HA_TOKEN, fetch })
  };
  const importer = env.STORAGESYSTEM_URL ? new StorageSystemImporter({ url: env.STORAGESYSTEM_URL, key: env.STORAGESYSTEM_KEY, fetch }) : null;
  return new PointerService({ store, drivers, defaultDriver: env.POINTER_DRIVER || 'ha', importer,
    tour: { seconds: env.POINTER_TOUR_SECONDS, rounds: env.POINTER_TOUR_ROUNDS } });
}

export function createApp(service, env = process.env) {
  const apiKey = env.POINTER_API_KEY?.trim() || '';
  return createServer(async (req, res) => {
    const json = (value, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      const method = req.method;

      if (path === '/healthz' && method === 'GET') return json({ ok: true, version });
      if (assets.has(path) && method === 'GET') {
        const [file, type] = assets.get(path);
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
        return res.end(readFileSync(new URL(`../web/${file}`, import.meta.url)));
      }
      if (!path.startsWith('/api/') && path !== '/mcp') throw new InputError('Not found.', 404);

      // A browser on another site must not drive the lasers through a visitor on the LAN.
      if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw new InputError('Origin is not allowed.', 403);
      if (apiKey) {
        const given = req.headers['x-api-key']?.trim() || req.headers.authorization?.replace(/^Bearer\s+/i, '').trim() || '';
        if (!equal(given, apiKey)) throw new InputError('Invalid or missing API key.', 401);
      }

      if (path === '/mcp') {
        if (method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); return res.end(); }
        let input;
        try { input = await body(req, 256 * 1024); }
        catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error.' } }, 400); }
        const list = Array.isArray(input) ? input : [input];
        const results = (await Promise.all(list.map(m => handleMcp(m, service, version)))).filter(Boolean);
        if (!results.length) { res.writeHead(202); return res.end(); }
        return json(Array.isArray(input) ? results : results[0]);
      }

      const parts = path.split('/').slice(2).map(decodeURIComponent); // after /api/
      // Odd segments are names (/targets/:name/aims/:pointer); /import/<source> is the one fixed route.
      const route = path.startsWith('/api/import/') ? `${method} ${path.slice(4)}`
        : `${method} /${parts.map((p, i) => (i % 2 ? ':' : p)).join('/')}`;
      switch (route) {
        case 'GET /info':
          return json({ version, importer: !!service.importer, drivers: Object.keys(service.drivers), defaultDriver: service.defaultDriver, tour: service.tour });
        case 'GET /pointers':
          return json({ pointers: await service.listPointers() });
        case 'POST /pointers':
          return json(service.savePointer(await body(req)), 201);
        case 'DELETE /pointers/:':
          return json(service.deletePointer(parts[1]));
        case 'GET /targets':
          return json({ targets: service.listTargets(url.searchParams.get('query') || undefined) });
        case 'POST /targets':
          return json(service.saveTarget(await body(req)), 201);
        case 'GET /targets/:':
          return json(service.getTarget(parts[1]));
        case 'DELETE /targets/:':
          return json(service.deleteTarget(parts[1]));
        case 'PUT /targets/:/aims/:':
          return json(service.saveAim(parts[1], parts[3], await body(req)));
        case 'DELETE /targets/:/aims/:':
          return json(service.deleteAim(parts[1], parts[3]));
        // The route pattern turns /settings/tour into /settings/:, so the name is checked here.
        case 'GET /settings/:':
          if (parts[1] !== 'tour') throw new InputError('Not found.', 404);
          return json(service.tour);
        case 'PUT /settings/:':
          if (parts[1] !== 'tour') throw new InputError('Not found.', 404);
          return json(service.saveTour(await body(req)));
        // The teach UI's chosen target, and saving an aim there (for a hardware controller).
        case 'GET /teach':
          return json(service.teach);
        case 'PUT /teach':
          return json(service.selectTeachTarget(await body(req)));
        case 'POST /teach/:':
          if (parts[1] !== 'save') throw new InputError('Not found.', 404);
          return json(service.saveTeachAim(await body(req)));
        case 'POST /point-at': {
          const input = await body(req);
          if (input.targets !== undefined) return json(await service.pointAtTargets(input.targets, { all: input.all === true, seconds: input.seconds, rounds: input.rounds }));
          return json(await service.pointAt(input.target, { all: input.all === true }));
        }
        case 'POST /point-raw': {
          const input = await body(req);
          return json(await service.pointRaw(input.pointer, input.pan, input.tilt));
        }
        case 'POST /laser-off': {
          const input = await body(req);
          return json(await service.laserOff(input.pointer || undefined));
        }
        case 'POST /import/storagesystem':
          return json(await service.importStorageSystem());
        default:
          throw new InputError('Not found.', 404);
      }
    } catch (error) {
      if (error instanceof InputError) return json({ error: error.message, ...(error.details || {}) }, error.status);
      console.error(error);
      return json({ error: 'Internal error.' }, 500);
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const service = buildService();
  const port = Number(process.env.PORT || 3240);
  const server = createApp(service).listen(port, process.env.HOST || '0.0.0.0', () => {
    console.log(`Pointer Service ${version} on port ${port} (default driver: ${service.defaultDriver})`);
  });
  const stop = () => server.close(() => { service.store.close(); process.exit(0); });
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
