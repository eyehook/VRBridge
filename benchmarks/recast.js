// Disposable in-memory scene. No connection to the running bridge or scene-data.
import assert from 'node:assert/strict';
import { cpus, tmpdir } from 'node:os';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createSceneState } from '../server/scene.js';
import { applicationFiles } from '../server/application.js';
import { Scene } from 'three';
import { createRegistry } from '../client/operations.js';
import { createSceneRenderer } from '../client/scene.js';

const now = () => performance.now();
const percentiles = times => {
  times.sort((a, b) => a - b);
  return [0.5, 0.95, 0.99, 1].map(p => +times[Math.ceil(times.length * p) - 1].toFixed(4));
};
function fixture() {
  const state = createSceneState(
    { maxDimension: 100, maxObjects: 256, maxScale: 20 },
    {
      initial: { objects: [], nextId: 0 },
      save: async () => {},
      publish: () => {},
    },
  );
  const run = async (op, params) => {
    const r = await state.execute(op, params);
    assert.ok(r.success, r.error?.message);
    return r.result;
  };
  return { state, run };
}

async function measure(count) {
  const { state, run } = fixture();
  const gate = await run('scene.create', {
    type: 'box',
    position: [0, 1, 0],
    geometry: { width: 1, height: 2, depth: 4 },
  });
  const body = await run('physics.create', {
    target: gate.id,
    body: 'kinematic',
    colliders: [{ shape: 'box', size: [1, 2, 4] }],
  });
  const start = now();
  const { id: mapId, definition } = await run('navigation.bake', {
    settings: {
      name: 'Crossing',
      bounds: { min: [-40, -1, -40], max: [40, 5, 40] },
      resolution: 0.25,
      profiles: [{ id: 'adult', radius: 0.3, height: 1.7, step: 0.2, slope: 30 }],
      obstacles: [{ physics: body.id }],
    },
  });
  const bake = now() - start;
  const options = { mapId, profile: 'adult' };
  const samples = [];
  for (let i = 0; i < 101; i++) {
    const t = now();
    const r = await run('navigation.findPath', { ...options, start: [-16, 0, -8], destination: [16, 0, 8] });
    if (i) samples.push(now() - t);
    assert.ok(r.found);
  }
  const operations = [];
  for (let i = 0; i < count; i++) {
    const x = i % 2 ? 15 : -15,
      z = Math.floor(i / 2) - Math.floor(count / 4);
    operations.push(
      { operation: 'group.create', as: 'root' + i, params: { label: 'Agent ' + i, position: [x, 0, z] } },
      {
        operation: 'navigation.create',
        params: { ...options, target: { $ref: 'root' + i }, speed: 2, autoStart: true, destination: [-x, 0, z] },
      },
    );
  }
  await run('scene.applyBatch', { operations });
  const render = createSceneRenderer(new Scene()),
    registry = createRegistry();
  render.registerBehaviors(registry);
  const live = async (operation, params = {}) => {
    const reply = await registry.dispatch({ operation, params });
    assert.ok(reply.success, reply.error?.message);
    return reply.result;
  };
  const fetch = globalThis.fetch;
  globalThis.fetch = async url => new Response(await state.navigationAsset(url.split('/').at(-1)));
  const t = now();
  try {
    for (const m of state.snapshot()) await render(...m);
  } finally {
    globalThis.fetch = fetch;
  }
  const load = now() - t;
  const times = [],
    updates = [],
    crowd = [];
  let clock = now(),
    last = 0;
  for (let frame = 0; frame < 2700; frame++) {
    if (frame < 1350 && frame % 180 === 90) {
      const result = await live('action.execute', {
        actions: [{ type: 'entity.setPosition', target: gate.id, position: [0, 1, frame % 360 === 90 ? 6 : 0] }],
      });
      assert.ok(!result.error);
    }
    const before = now();
    render.tick((clock += 1000 / 90), []);
    times.push(now() - before);
    const stats = await live('navigation.stats');
    assert.deepEqual(stats.errors, []);
    if (stats.updates > last) updates.push(stats.obstacleMs);
    last = stats.updates;
    crowd.push(stats.crowdMs);
  }
  const outcomes = {};
  for (const { id } of await run('navigation.list', {})) {
    const { status, reason, foot } = await live('navigation.inspect', { id });
    if (status !== 'arrived') console.log(status, reason, foot);
    outcomes[status] = (outcomes[status] ?? 0) + 1;
  }
  console.log({
    count,
    bake: +bake.toFixed(2),
    bytes: definition.bytes,
    load: +load.toFixed(2),
    peakMiB: process.resourceUsage().maxRSS / 1024,
    query: percentiles(samples),
    tick: percentiles(times),
    obstacle: percentiles(updates),
    crowd: percentiles(crowd),
    outcomes,
  });
  await render({ type: 'scene.clear' });
}

async function browser() {
  const { state, run } = fixture();
  const [setup, bake, agents] = JSON.parse(
    await readFile(new URL('../examples/recast-pursuit.json', import.meta.url)),
  );
  const { aliases } = await run(setup.operation, setup.params);
  bake.params.settings.obstacles[0].physics = aliases.gateBody;
  const { id } = await run(bake.operation, bake.params);
  const { aliases: ids } = await run(
    agents.operation,
    JSON.parse(JSON.stringify(agents.params).replaceAll('<map>', id).replaceAll('<beacon>', aliases.beacon)),
  );
  const page = await applicationFiles.get('/').load('test');
  const html =
    page.slice(0, page.indexOf('<script type="module">')) +
    `
    </head><body><img hidden src="/pending"><script type="module">
    window.deliver=value=>navigator.sendBeacon('/result',JSON.stringify(value));
    </script><script>window.onerror=(msg)=>navigator.sendBeacon('/result',JSON.stringify(String(msg)));</script><script type="module">
    import { Scene } from 'three';
    import { createSceneRenderer } from '/scene.js';
    import { createRegistry } from '/operations.js';
    try {
      const render=createSceneRenderer(new Scene()), registry=createRegistry();
      render.registerBehaviors(registry);
      const frames=await (await fetch('/snapshot')).json();
      for(const frame of frames) await render(frame);
      globalThis.fetch=()=>{throw Error('Disconnected');};
      const segment={from:[-2,.6,-2.5],to:[2,.6,-2.5]};
      for (const operation of ['physics.raycast','physics.raycastAll','physics.shapeCast']) {
        const params=operation==='physics.shapeCast' ? {...segment,shape:{type:'sphere',radius:.25}} : segment;
        const reply=await registry.dispatch({operation,params});
        const hit=reply.result?.hit ?? reply.result?.hits?.[0];
        if (hit?.physics!==${JSON.stringify(aliases.gateBody)}) throw Error(operation+' missed the gate');
      }
      let time=performance.now();
      for(let i=0;i<720;i++) render.tick(time+=1000/72,[]);
      const results=[];
      for(const id of ${JSON.stringify([ids.first, ids.second])}) {
        const r=await registry.dispatch({operation:'navigation.inspect',params:{id}});
        results.push([r.result.status,r.result.foot]);
      }
      window.deliver(results);
    } catch(e) { window.deliver(String(e.stack)); }
    </script></body></html>`;
  let pending, results;
  const server = createServer(async (req, res) => {
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html');
      return res.end(html);
    }
    if (req.url === '/pending') {
      pending = res;
      if (results) res.end();
      return;
    }
    if (req.url === '/result') {
      let text = '';
      for await (const chunk of req) text += chunk;
      results = JSON.parse(text);
      pending?.end();
      return res.end();
    }
    if (req.url === '/snapshot') return res.end(JSON.stringify([...state.snapshot()].map(([m]) => m)));
    if (req.url.startsWith('/surfaces/')) return res.end(await state.navigationAsset(req.url.split('/').at(-1)));
    const asset = applicationFiles.get(req.url);
    if (!asset) {
      res.writeHead(404);
      return res.end();
    }
    res.setHeader('Content-Type', asset.type);
    res.end(await asset.load('test'));
  });
  const data = await mkdtemp(join(tmpdir(), 'vrb-browser-'));
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await promisify(execFile)(
      process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      [
        '--headless',
        '--disable-gpu',
        '--no-first-run',
        '--disable-background-networking',
        '--user-data-dir=' + data,
        '--dump-dom',
        'http://127.0.0.1:' + server.address().port,
      ],
      { timeout: 30000 },
    );
    console.log(results);
    assert.ok(
      results.length === 2 &&
        results.every(([status, p]) => ['moving', 'holding'].includes(status) && p[0] > 2 && p[2] > -6.5),
    );
  } finally {
    server.close();
    await rm(data, { recursive: true, force: true, maxRetries: 3 });
  }
}
console.log(cpus()[0].model, process.version);
if (process.argv.includes('--browser')) await browser();
else for (const count of [1, 8, 32, 64]) await measure(count);
