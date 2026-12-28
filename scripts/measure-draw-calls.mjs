// Measures draw calls per frame (renderer.info.render.calls) across 40 fixed views:
// five spots around the map x eight compass directions, at player eye height.
//
//   node scripts/measure-draw-calls.mjs [--json]
//
// Starts the Vite dev server, opens the game in headless Chrome (CHROME_PATH or
// google-chrome on PATH) over the DevTools protocol, then for each view places the
// camera, renders one frame and reads renderer.info. Shadow passes are included.
// Prints per-view counts and the median. Nothing here ships in the game bundle.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createServer } from 'vite';

const CDP_PORT = 9334;
const WIDTH = 1280;
const HEIGHT = 720;
const SPOTS = [
  { name: 'spawn', x: 0, z: 8 },
  { name: 'north', x: 0, z: -60 },
  { name: 'east', x: 60, z: 0 },
  { name: 'south', x: 0, z: 60 },
  { name: 'west', x: -60, z: 0 },
];
// three.js yaw 0 looks down -Z (north); positive yaw turns left (towards -X).
const DIRECTIONS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'].map((name, i) => ({ name, yaw: -i * (Math.PI / 4) }));

async function cdp(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => {
    ws.addEventListener('open', r, { once: true });
    ws.addEventListener('error', j, { once: true });
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) pending.get(msg.id)(msg), pending.delete(msg.id);
  });
  const send = (method, params = {}) =>
    new Promise((res) => {
      pending.set(++id, res);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
    return r.result?.result?.value;
  };
  return { send, evaluate, close: () => ws.close() };
}

const MEASURE = (spots, dirs) => `(() => {
  const g = window.__kiwiscope;
  const eye = 1.7;
  const out = [];
  for (const s of ${JSON.stringify(spots)}) {
    for (const d of ${JSON.stringify(dirs)}) {
      g.camera.position.set(s.x, g.world.heightAt(s.x, s.z) + eye, s.z);
      g.camera.rotation.set(0, d.yaw, 0, 'YXZ');
      g.renderer.render(g.scene, g.camera);
      out.push({ spot: s.name, dir: d.name, calls: g.renderer.info.render.calls, triangles: g.renderer.info.render.triangles });
    }
  }
  return out;
})()`;

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const server = await createServer({ configFile: 'vite.config.js', server: { port: 5199, strictPort: false }, logLevel: 'error' });
await server.listen();
const appUrl = server.resolvedUrls.local[0];
const profile = await mkdtemp(join(tmpdir(), 'kiwiscope-chrome-'));
const chrome = spawn(
  process.env.CHROME_PATH || 'google-chrome',
  [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    `--window-size=${WIDTH},${HEIGHT}`,
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--no-first-run',
    '--mute-audio',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

let client;
try {
  let page;
  for (let i = 0; i < 80 && !page; i++) {
    try {
      page = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()).find((t) => t.type === 'page');
    } catch {}
    if (!page) await sleep(250);
  }
  if (!page) throw new Error('Chrome DevTools endpoint not reachable');
  client = await cdp(page.webSocketDebuggerUrl);
  await client.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
  await client.send('Page.navigate', { url: appUrl });
  for (let i = 0; i < 240; i++) {
    if (await client.evaluate('!!(window.__kiwiscope && window.__kiwiscope.renderer.info.render.frame > 2)').catch(() => false)) break;
    await sleep(250);
  }
  const views = await client.evaluate(MEASURE(SPOTS, DIRECTIONS));
  const result = { median: median(views.map((v) => v.calls)), views };
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else {
    for (const v of views) console.log(`${v.spot.padEnd(6)} ${v.dir.padEnd(2)} ${String(v.calls).padStart(6)}`);
    console.log(`median draw calls over ${views.length} views: ${result.median}`);
  }
} finally {
  client?.close();
  chrome.kill();
  await server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
