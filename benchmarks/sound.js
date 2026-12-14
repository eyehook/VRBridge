// Run with node benchmarks/sound.js on a Mac with Chrome. Only fixture files are served.
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { tone, silentMp3 } from './sound-fixtures.js';

const page = `<!doctype html><body><img src="/pending"><script type="module">
import { createSoundRuntime } from '/sound.js';
try {
  const context = new AudioContext();
  const listener = { elements: [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1] };
  const emitter = { elements: [...listener.elements] };
  emitter.elements[14] = -2;
  const runtime = createSoundRuntime(a => a.id ? emitter : listener, () => context);
  await runtime.sync(['tone', 'mp3']);
  if (!runtime.inspect().ready) throw Error(JSON.stringify(runtime.inspect()));
  const anchor = { kind: 'entity', id: 'panel' };
  for (let i = 0; i < 16; i++) runtime.execute({ type: 'sound.play', soundId: 'tone', volume: 0.1, anchor,
    loop: true, channel: String(i) });
  const samples = [];
  for (let i = 0; i < 130; i++) {
    const start = performance.now();
    for (let j = 0; j < 100; j++) {
      emitter.elements[12] = Math.sin(j * 0.05);
      runtime.tick();
    }
    if (i >= 30) samples.push((performance.now() - start) / 100);
  }
  samples.sort((a,b) => a-b);
  runtime.reset();
  await context.close();
  // Render a single spatial source into stereo PCM to check actual output without speakers.
  const offline = new OfflineAudioContext(2, 24000, 48000);
  // Offline contexts are suspended while scheduling. Expose the same node factories as a running context.
  const test = createSoundRuntime(a => a.id ? emitter : listener, () => ({
    state: 'running', listener: offline.listener, destination: offline.destination,
    createPanner: () => offline.createPanner(), createGain: () => offline.createGain(),
    createBufferSource: () => offline.createBufferSource(), decodeAudioData: data => offline.decodeAudioData(data),
  }));
  await test.sync(['tone']);
  test.execute({ type: 'sound.play', soundId: 'tone', anchor });
  const output = await offline.startRendering();
  const energy = [0, 1].map(i => output.getChannelData(i).reduce((sum, n) => sum + n*n, 0));
  if (!energy.every(n => n > 0)) throw Error('No stereo output');
  document.body.textContent = 'PASS ' + JSON.stringify({ browser: navigator.userAgent,
    median: samples[50], p95: samples[95], energy });
} catch (error) { document.body.textContent = error.stack; } finally { await fetch("/done"); }
</script>`;

const files = new Map([['/', ['text/html', page]], ['/sounds/tone', ['audio/wav', tone()]],
  ['/sounds/mp3', ['audio/mpeg', silentMp3()]]]);
for (const name of ['sound', 'operations', 'protocol']) {
  files.set('/' + name + '.js', ['text/javascript', await readFile(new URL('../client/' + name + '.js', import.meta.url))]);
}
let waiting;
const server = createServer((request, response) => {
  if (request.url === '/pending') { waiting = response; return; }
  if (request.url === '/done') { waiting?.end(); response.end(); return; }
  const file = files.get(request.url);
  if (!file) return response.writeHead(404).end();
  response.writeHead(200, { 'Content-Type': file[0] }).end(file[1]);
});
const profile = await mkdtemp(join(tmpdir(), 'vrbridge-audio-'));
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { stdout } = await promisify(execFile)('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ['--headless', '--mute-audio', '--no-first-run', '--disable-background-networking', '--user-data-dir=' + profile,
      '--autoplay-policy=no-user-gesture-required', '--dump-dom',
      'http://127.0.0.1:' + server.address().port], { timeout: 30000 });
  const result = stdout.split('<body>')[1]?.split('</body>')[0];
  if (!result?.startsWith('PASS')) throw Error(result?.slice(0, 500) ?? 'No result');
  console.log(result);
} finally {
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
