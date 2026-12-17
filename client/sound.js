import { OperationError } from './operations.js';

const limit = 16;
const headset = { ref: 'headset' };

function position(node, m) {
  node.positionX.value = m[12];
  node.positionY.value = m[13];
  node.positionZ.value = m[14];
}

export function createSoundRuntime(resolve, createContext = () => new AudioContext()) {
  let context, lastError = null;
  const buffers = new Map();
  const retained = new Map();
  let published = new Set();
  const failures = new Map();
  const voices = new Set();
  const channels = new Map();

  function report(code, message, soundId) {
    lastError = { code, message, ...(soundId ? { soundId } : {}) };
  }

  function activate() {
    if (context && context.state !== 'running') {
      context.resume().catch(error => report('AUDIO_BLOCKED', error.message));
    }
  }

  function release(voice, stop = true) {
    if (!voices.delete(voice)) return;
    const { source, gain, panner, channel } = voice;
    if (channel) channels.delete(channel);
    source.onended = null;
    if (stop) source.stop();
    source.disconnect();
    panner?.disconnect();
    gain.disconnect();
  }

  function reset() {
    for (const voice of voices) release(voice);
    lastError = null;
  }

  async function sync(ids, signal) {
    published = new Set(ids);
    const keep = new Set([...ids, ...retained.keys()]);
    for (const voice of voices) if (!keep.has(voice.soundId)) release(voice);
    for (const id of buffers.keys()) if (!keep.has(id)) buffers.delete(id);
    failures.clear();
    // Limit concurrent downloads and decoder scratch space on headsets.
    const pending = ids.filter(id => !buffers.has(id));
    async function worker() {
      while (pending.length) {
        const id = pending.shift();
        try {
          context ??= createContext();
          const response = await fetch('/sounds/' + id, { signal });
          if (!response.ok) throw new Error('Sound download failed (HTTP ' + response.status + ').');
          const buffer = await context.decodeAudioData(await response.arrayBuffer());
          signal?.throwIfAborted();
          buffers.set(id, buffer);
        } catch (error) {
          signal?.throwIfAborted();
          const reason = error.message || 'Sound decoding failed.';
          failures.set(id, reason);
          report('SOUND_UNAVAILABLE', reason, id);
        }
      }
    }
    await Promise.all([worker(), worker()]);
  }

  function updateListener() {
    const m = resolve(headset)?.elements;
    if (!m) return false;
    const listener = context.listener;
    position(listener, m);
    listener.forwardX.value = -m[8];
    listener.forwardY.value = -m[9];
    listener.forwardZ.value = -m[10];
    listener.upX.value = m[4];
    listener.upY.value = m[5];
    listener.upZ.value = m[6];
    return true;
  }

  function tick() {
    let listenerReady;
    for (const voice of voices) {
      if (!voice.anchor) continue;
      listenerReady ??= updateListener();
      const frame = listenerReady && resolve(voice.anchor);
      if (frame) position(voice.panner, frame.elements);
      if (voice.muted !== !frame) {
        voice.muted = !frame;
        voice.gain.gain.value = frame ? voice.volume : 0;
      }
    }
  }

  function execute({ type, soundId, anchor, volume = 1, loop = false, channel }, spawn) {
    const previous = channel && channels.get(channel);
    if (type === 'sound.stop') {
      if (previous) release(previous);
      return;
    }
    let source, gain, panner;
    try {
      if (failures.has(soundId)) throw new OperationError('SOUND_UNAVAILABLE', failures.get(soundId));
      if (!buffers.has(soundId)) throw new OperationError('SOUND_NOT_FOUND', 'Use a loaded ID from sound.inspect.');
      if (context.state !== 'running') throw new OperationError('AUDIO_BLOCKED', 'Interact with the viewer to enable audio.');
      if (!previous && voices.size >= limit) throw new OperationError('VOICE_LIMIT', 'All 16 sound voices are busy.');
      if (anchor) {
        const frame = resolve(anchor);
        if (!frame || !updateListener()) throw new OperationError('ANCHOR_UNAVAILABLE', 'Sound source or listener unavailable.');
        panner = context.createPanner();
        panner.panningModel = 'HRTF';
        panner.distanceModel = 'inverse';
        panner.refDistance = 1;
        panner.rolloffFactor = 1;
        position(panner, frame.elements);
      }
      source = context.createBufferSource();
      source.buffer = buffers.get(soundId);
      source.loop = loop;
      gain = context.createGain();
      gain.gain.value = volume;
      source.connect(panner ?? gain);
      if (panner) panner.connect(gain);
      gain.connect(context.destination);
      const voice = { source, gain, panner, spawn, soundId, volume, loop, channel, anchor, muted: false };
      source.onended = () => release(voice, false);
      source.start();
      if (previous) release(previous);
      voices.add(voice);
      if (channel) channels.set(channel, voice);
    } catch (error) {
      source?.disconnect();
      panner?.disconnect();
      gain?.disconnect();
      const code = error instanceof OperationError ? error.code : 'PLAYBACK_FAILED';
      report(code, error.message, soundId);
      throw new OperationError(code, error.message);
    }
  }

  function assets() {
    return [...Array.from(buffers.keys(), soundId => ({ soundId, status: 'loaded' })),
      ...Array.from(failures, ([soundId, reason]) => ({ soundId, status: 'unavailable', reason }))];
  }

  return {
    sync, activate, execute, reset, tick, assets,
    loaded: id => buffers.has(id),
    get failureCount() { return failures.size; },
    retain(id) {
      retained.set(id, (retained.get(id) ?? 0) + 1);
      return () => {
        const remaining = retained.get(id) - 1;
        if (remaining) retained.set(id, remaining);
        else {
          retained.delete(id);
          if (!published.has(id)) buffers.delete(id);
        }
      };
    },
    removeSpawn(id) {
      for (const voice of voices) if (voice.spawn === id) release(voice);
    },
    removeAnchor(id) {
      for (const voice of voices) if (voice.anchor?.id === id) release(voice);
    },
    inspect() {
      const state = context?.state ?? 'inactive';
      return { source: 'runtime', state, ready: state === 'running' && failures.size === 0,
        activeCount: voices.size, limit, lastError, assets: assets(),
        active: Array.from(voices, ({ soundId, volume, loop, muted, anchor, channel }) =>
          ({ soundId, volume, loop, muted, ...(anchor ? { anchor } : {}), ...(channel ? { channel } : {}) })) };
    },
  };
}
