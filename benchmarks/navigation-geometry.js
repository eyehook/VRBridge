// Run with node benchmarks/navigation-geometry.js. Set CHROME to override the Mac executable.
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir, cpus } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { applicationFiles } from '../server/application.js';
import { createSceneState } from '../server/scene.js';
import { fixtures } from './navigation-cases.js';
import { objects, sample, verify } from '../test/navigation-fixtures.js';

const scene = createSceneState({ maxObjects: 128, maxDimension: 20, maxScale: 20 },
  { initial: { objects, nextId: 20, floorVisible: false } });
verify(scene.authoredGeometry());
const [snapshot] = scene.snapshot().next().value;
function measure(geometry) {
  const profile = { radius: 0.2, height: 1.2 };
  const start = performance.now();
  let layers = 0, blocked = 0;
  for (let i = 0; i <= 80; i++) for (let j = 0; j <= 80; j++) {
    const x = i / 4 - 4, z = j / 4 - 11;
    layers += geometry.heights(x, z, 35).length;
    if (geometry.horizontalBlocker([x, 0, z], [x, 0, z + 0.25], profile)) blocked++;
  }
  return { layers, blocked, ms: performance.now() - start };
}
const node = measure(sample(snapshot));
console.log(cpus()[0].model, process.version, node);

const bridge = createSceneState({ maxObjects: 128, maxDimension: 20, maxScale: 20 },
  { initial: { objects: [], nextId: 0 }, async save() {}, publish() {} });
async function call(operation, params) {
  const reply = await bridge.execute(operation, params);
  if (!reply.success) throw new Error(reply.error.message);
  return reply.result;
}
const queries = await fixtures(call);
const expected = await Promise.all(queries.map(query => call('navigation.findPath', query)));
const [routeSnapshot] = bridge.snapshot().next().value;
const { id: groupId } = await call('group.create', { label: 'Rover', position: [0,0.4,-5] });
const { mapId } = await call('navigation.bake', {
  name: 'Courtyard', bounds: { min: [-10,-1,-10], max: [10,7,10] }, resolution: 0.25,
  profile: { radius: 0.3, height: 1.2, maxSlopeDegrees: 30, maxStep: 0.2, maxDrop: 0.3 },
});
const { id: binding } = await call('navigation.create', { groupId, mapId, speed: 0.8, arrivalRadius: 0.2,
  pivotOffset: [0,0.4,0], destination: [4,0,-5], faceRoute: true, autoStart: true });
const [movementSnapshot] = bridge.snapshot().next().value;

const page = await applicationFiles.get('/').load('test');
const imports = page.match(/<script type="importmap">.*?<\/script>/)[0];
const server = createServer(async ({ url }, res) => {
  if (url === '/') {
    res.setHeader('Content-Type', 'text/html');
    return res.end(`${imports}<body><script type="module">
      import { verify, sample } from '/navigation-fixtures.js';
      import { Scene } from 'three';
      import { createSceneRenderer } from '/scene.js';
      import { createRegistry } from '/operations.js';
      import { createNavigationDebug } from '/navigation-debug.js';
      const snapshot = ${JSON.stringify(snapshot)};
      verify(snapshot);
      const counts = (${measure})(sample(snapshot));
      const scene = new Scene(), viewer = createNavigationDebug(scene);
      const queries = ${JSON.stringify(queries)}, expected = ${JSON.stringify(expected)};
      viewer.sync(${JSON.stringify(routeSnapshot)});
      try {
        await viewer.debug({ enabled: true, mapId: queries[0].mapId });
        const rates = [60,72,90], viewers = [];
        for (const hz of rates) {
          const render = createSceneRenderer(new Scene()), registry = createRegistry();
          render.registerBehaviors(registry);
          await render(${JSON.stringify(movementSnapshot)});
          viewers.push({ render, registry, hz });
        }
        globalThis.fetch = async () => { throw new Error('offline'); };
        for (const [i, params] of queries.entries()) {
          const { route } = await viewer.debug({ enabled: true, ...params });
          if (JSON.stringify(route) !== JSON.stringify(expected[i])) throw new Error('Different route ' + i);
        }
        await viewer.debug({ enabled: false });
        if (scene.children.length) throw new Error('Overlay remains');
        const offlineTravel = [];
        for (const { render, registry, hz } of viewers) {
          let error = 0;
          for (let i = 0; i <= hz * 6; i++) {
            render.tick(i * 1000 / hz);
            if (i % hz) continue;
            const { result } = await registry.dispatch({ operation: 'navigation.inspect', params: { id: '${binding}' } });
            error = Math.max(error, Math.abs(result.foot[0] - Math.min(3.8, 0.8 * i / hz)));
            if (i === hz * 6 && result.status !== 'arrived') throw new Error('Failed to arrive');
          }
          if (error > 0.001) throw new Error('Motion error at ' + hz + ' Hz');
          offlineTravel.push({ hz, error });
        }
        document.body.textContent = 'PASS ' + JSON.stringify({ ...counts, offlineRoutes: queries.length, offlineTravel });
      } catch (error) {
        document.body.textContent = 'Failed: ' + error.message;
      }
    </script>`);
  }
  if (url.startsWith('/navigation/assets/')) {
    return res.end(await bridge.navigationAsset(url.split('/').pop()));
  }
  if (url === '/navigation-fixtures.js') {
    res.setHeader('Content-Type', 'text/javascript');
    return res.end(await readFile(new URL('../test/navigation-fixtures.js', import.meta.url)));
  }
  const file = applicationFiles.get(url.replace(/^\/client\//, '/'));
  if (!file) return res.writeHead(404).end();
  res.setHeader('Content-Type', file.type);
  res.end(await file.load('test'));
});
const profile = await mkdtemp(join(tmpdir(), 'vrbridge-geometry-'));
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { stdout } = await promisify(execFile)(
    process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ['--headless', '--virtual-time-budget=10000', '--disable-background-networking', '--user-data-dir=' + profile, '--dump-dom',
      'http://127.0.0.1:' + server.address().port + '/'], { timeout: 30000 });
  const result = stdout.match(/<body>PASS (.*?)<\/body>/);
  if (!result) throw new Error('Viewer geometry fixtures failed. ' + stdout.slice(0, 500));
  const chrome = JSON.parse(result[1]);
  console.log('Chrome', chrome);
  if (node.layers !== chrome.layers || node.blocked !== chrome.blocked) throw new Error('Probe counts differ.');
} finally {
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
