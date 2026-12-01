import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createApp, buildService } from '../src/server.js';

const web = new URL('../web/', import.meta.url);
const read = name => readFile(new URL(name, web), 'utf8');
const html = await read('index.html');
const script = await read('app.js');
const sprite = await read('kit/icons.js');

test("the page loads Snille's WebUI Kit and its icon sprite", async () => {
  assert.match(html, /<html lang="en" data-skin="snille">/);
  assert.match(html, /<script src="\/kit\/snille-theme\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\/kit\/snille\.css">\s*<link rel="stylesheet" href="\/style\.css">/);
  assert.match(html, /<script src="\/kit\/icons\.js"><\/script>/);
  assert.match(await read('kit/VERSION'), /^\d+\.\d+\.\d+\s*$/);
});

test("the favicons are the kit's crosshair", async () => {
  assert.match(html, /<link rel="icon" href="\/favicon\.ico" sizes="48x48">/);
  assert.match(html, /<link rel="icon" href="\/favicon\.svg" type="image\/svg\+xml">/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png">/);
});

// A missing icon draws nothing and raises no error, so check every name used.
test('every icon the page uses is in the kit sprite', () => {
  const used = new Set([
    ...html.matchAll(/#lucide-([a-z0-9-]+)/g),
    ...script.matchAll(/#lucide-([a-z0-9-]+)/g),
    // button(label, onClick, disabled, icon): the icon is the quoted name after the disabled flag.
    ...script.matchAll(/(?:false|index === [^,]+), '([a-z0-9-]+)'(?:, '[^']*')?\)/g)
  ].map(m => m[1]));
  assert.ok(used.size > 3);
  assert.deepEqual([...used].filter(name => !sprite.includes(`id=\\"lucide-${name}\\"`)), []);
});

test('the page keeps no colours of its own', async () => {
  const css = await read('style.css');
  assert.doesNotMatch(css, /:root|--bg:|prefers-color-scheme/);
  assert.equal(css.match(/#[0-9a-f]{3,6}\b/gi), null);
});

test('the server sends the kit files and favicons with their types', async t => {
  const server = createApp(buildService({ POINTER_DB: ':memory:', POINTER_DRIVER: 'fake' }), {}).listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  t.after(() => new Promise(r => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const [path, type] of [['/kit/snille.css', 'text/css'], ['/kit/snille-theme.js', 'text/javascript'], ['/kit/icons.js', 'text/javascript'],
    ['/kit/fonts/inter-latin.woff2', 'font/woff2'], ['/favicon.ico', 'image/x-icon'], ['/favicon.svg', 'image/svg+xml'], ['/apple-touch-icon.png', 'image/png']]) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.ok(res.headers.get('content-type').startsWith(type), path);
    await res.arrayBuffer();
  }
});
