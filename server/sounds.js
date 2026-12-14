import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { invalid, object, OperationError } from '../client/operations.js';
import { sceneDirectory } from './scene-paths.js';
import { sendJson } from './transport.js';
import { failure } from '../client/protocol.js';

const directory = join(sceneDirectory, 'sounds');
const soundId = { type: 'string', pattern: '^sound-[a-f0-9-]{36}$' };
const name = { type: 'string', pattern: '^[^\\u0000-\\u001f\\u007f]+$', maxLength: 120 };
const nameKey = value => value.normalize('NFC').toLowerCase();
const maxBytes = 8 * 1024 * 1024;
const fields = { soundId, name, mimeType: { enum: ['audio/wav', 'audio/mpeg'] },
  duration: { type: 'number', minimum: 0.000001, maximum: 30 }, bytes: { type: 'integer', minimum: 1, maximum: maxBytes } };
const descriptor = object(fields, Object.keys(fields));
const byId = object({ soundId }, ['soundId']);
export const soundOperations = {
  upload: { name: 'sound.upload', description: 'Copy a PCM WAV or MP3 effect from an absolute Mac path. Maximum 8 MiB and 30 seconds.',
    parameters: object({ name, path: { type: 'string', maxLength: 4096 } }, ['name', 'path']), response: descriptor },
  list: { name: 'sound.list', description: 'List all saved sound assets by name.', parameters: object(),
    response: { type: 'array', items: descriptor } },
  delete: { name: 'sound.delete', description: 'Remove an asset unused by saved triggers and stop its playback.',
    parameters: byId, response: byId },
};

function wavDuration(b) {
  if (b.length < 44 || b.toString('latin1', 8, 12) !== 'WAVE' || b.readUInt32LE(4) + 8 !== b.length) return;
  let rate, stride, bytes;
  for (let i = 12; i + 8 <= b.length;) {
    const tag = b.toString('latin1', i, i + 4);
    const size = b.readUInt32LE(i + 4);
    i += 8;
    if (i + size > b.length) return;
    if (tag === 'fmt ') {
      if (rate || size < 16 || b.readUInt16LE(i) !== 1) return;
      const channels = b.readUInt16LE(i + 2);
      rate = b.readUInt32LE(i + 4);
      const bits = b.readUInt16LE(i + 14);
      stride = channels * bits / 8;
      if (![1, 2].includes(channels) || ![8, 16, 24, 32].includes(bits) || rate < 8000 || rate > 96000 ||
          stride !== b.readUInt16LE(i + 12) || rate * stride !== b.readUInt32LE(i + 8)) return;
    }
    if (tag === 'data') {
      if (bytes !== undefined) return;
      bytes = size;
    }
    i += size + (size & 1);
  }
  if (rate && bytes && bytes % stride === 0) return bytes / stride / rate;
}

// Sum Layer III frames independently so variable bit rates work too.
function mp3Duration(b) {
  let i = 0;
  if (b.toString('latin1', 0, 3) === 'ID3') {
    if (b.length < 10 || b.subarray(6, 10).some(n => n > 127)) return;
    i = 10 + b.subarray(6, 10).reduce((n, part) => n * 128 + part, 0);
    if (b[3] === 4 && (b[5] & 16)) i += 10;
  }
  const high = [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320];
  const low = [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
  let seconds = 0;
  while (i < b.length) {
    if (b.length - i === 128 && b.toString('latin1', i, i + 3) === 'TAG') break;
    if (i + 4 > b.length || b[i] !== 255 || (b[i + 1] & 0xe6) !== 0xe2) return;
    const version = b[i + 1] >> 3 & 3;
    const flags = b[i + 2];
    const rate = [44100, 48000, 32000][flags >> 2 & 3] / [4, 0, 2, 1][version];
    const kbps = (version === 3 ? high : low)[flags >> 4];
    if (version === 1 || !rate || !kbps) return;
    const samples = version === 3 ? 1152 : 576;
    i += Math.floor(samples * 125 * kbps / rate) + (flags >> 1 & 1);
    if (i > b.length) return;
    seconds += samples / rate;
  }
  return seconds;
}

function checkLimit(rows) {
  if (rows.length > 64 || rows.reduce((s, r) => s + r.duration, 0) > 120) {
    throw new OperationError('SOUND_LIMIT', 'The preloaded catalog supports 64 sounds and 120 seconds total.');
  }
}

export async function loadSounds() {
  const ids = await readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const sounds = new Map();
  const names = new Set();
  for (const id of ids.filter(id => !invalid(id, soundId))) {
    const row = JSON.parse(await readFile(join(directory, id, 'sound.json'), 'utf8'));
    if (invalid(row, descriptor) || row.soundId !== id) throw new Error('Invalid sound metadata for ' + id);
    const key = nameKey(row.name);
    if (names.has(key)) throw new Error('Duplicate sound name ' + row.name);
    names.add(key);
    sounds.set(id, row);
  }
  checkLimit([...sounds.values()]);
  return sounds;
}

async function readSource(path, signal) {
  if (!isAbsolute(path) || path.includes('\0')) throw new OperationError('INVALID_PARAMETERS', 'Use an absolute Mac path.');
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => {
    throw new OperationError('SOUND_SOURCE_UNAVAILABLE', 'Cannot open the sound source.');
  });
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new OperationError('INVALID_SOUND', 'Choose a regular file.');
    if (info.size <= maxBytes) {
      const chunks = [];
      for await (const chunk of file.createReadStream({ end: maxBytes, autoClose: false, signal })) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      if (bytes.length <= maxBytes) return bytes;
    }
    throw new OperationError('PAYLOAD_TOO_LARGE', 'Sound files are limited to 8 MiB.');
  } finally {
    await file.close();
  }
}

export async function uploadSound(sounds, { name, path }, signal) {
  if (name.trim() !== name) throw new OperationError('INVALID_PARAMETERS', 'Remove surrounding whitespace.');
  if ([...sounds.values()].some(s => nameKey(s.name) === nameKey(name))) {
    throw new OperationError('SOUND_NAME_EXISTS', 'Choose a unique sound name.');
  }
  const data = await readSource(path, signal);
  const wav = data.toString('latin1', 0, 4) === 'RIFF';
  const duration = wav ? wavDuration(data) : mp3Duration(data);
  if (!duration || duration > 30) throw new OperationError('INVALID_SOUND', 'Use a mono or stereo PCM WAV or Layer III MP3 up to 30 seconds.');
  const row = { name, soundId: 'sound-' + randomUUID(), mimeType: wav ? 'audio/wav' : 'audio/mpeg', duration, bytes: data.length };
  checkLimit([...sounds.values(), row]);
  await mkdir(directory, { recursive: true });
  const temp = await mkdtemp(join(directory, '.upload-'));
  try {
    await writeFile(join(temp, 'audio'), data, { signal });
    await writeFile(join(temp, 'sound.json'), JSON.stringify(row), { signal });
    signal?.throwIfAborted();
    await rename(temp, join(directory, row.soundId));
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
  return row;
}

export async function deleteSound(id) {
  const temp = join(directory, '.deleted-' + randomUUID());
  await rename(join(directory, id), temp);
  await rm(temp, { recursive: true, force: true }).catch(error => console.warn('Sound cleanup failed', error));
}

export async function serveSound(request, response, id) {
  if (![undefined, 'same-origin'].includes(request.headers['sec-fetch-site']) || request.headers.origin) {
    return sendJson(response, 403, failure(null, 'FORBIDDEN', 'Use a same-origin request.'));
  }
  if (request.method !== 'GET') return sendJson(response, 405, failure(null, 'METHOD_NOT_ALLOWED', 'Use GET.'));
  if (!invalid(id, soundId)) {
    try {
      const row = JSON.parse(await readFile(join(directory, id, 'sound.json'), 'utf8'));
      if (!invalid(row, descriptor) && row.soundId === id) {
        const data = await readFile(join(directory, id, 'audio'));
        if (data.length !== row.bytes) throw new Error('Sound file size mismatch.');
        response.writeHead(200, { 'Content-Type': row.mimeType, 'Content-Length': data.length,
          'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
        return response.end(data);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  sendJson(response, 404, failure(null, 'SOUND_NOT_FOUND', 'No sound available for that ID.'));
}
