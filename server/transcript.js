import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const maxReadBytes = 1024 * 1024;
const maxMessages = 40;
const maxMessageLength = 3200;

const sessionsDir = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');

async function findLatestTranscript() {
  const today = new Date();
  const year = String(today.getFullYear());
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const day = String(today.getDate()).padStart(2, '0');
  const directory = join(sessionsDir, year, month, day);

  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }

  let latest;
  for (const entry of entries) {
    if (!entry.isFile() || !/^rollout-.*\.jsonl$/.test(entry.name)) continue;
    const path = join(directory, entry.name);
    try {
      const { mtimeMs } = await stat(path);
      if (!latest || mtimeMs > latest.mtimeMs || (mtimeMs === latest.mtimeMs && path > latest.path)) {
        latest = { path, mtimeMs };
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return latest?.path;
}

export function watchTranscript({ path: configuredPath }, publish) {
  let previousFile;
  let previousMessages;
  let warned = false;
  let stopped = false;
  let timer;
  function clearTranscript() {
    previousFile = undefined;
    if (!stopped && previousMessages !== undefined) {
      publish(JSON.stringify({ type: 'transcript', messages: [] }));
      previousMessages = undefined;
    }
  }

  async function poll() {
    try {
      const path = configuredPath ?? await findLatestTranscript();
      if (!path) {
        clearTranscript();
        return;
      }
      const file = await open(path, 'r');
      try {
        const { size, mtimeMs, ino } = await file.stat();
        const version = `${path}:${ino}:${mtimeMs}:${size}`;
        if (version === previousFile) return;
        const offset = Math.max(0, size - maxReadBytes);
        const buffer = Buffer.alloc(size - offset);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
        const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
        if (offset > 0) lines.shift();
        const completeLines = lines.slice(0, -1);
        const messages = [];
        for (let index = completeLines.length - 1; index >= 0 && messages.length < maxMessages; index--) {
          const message = readMessage(completeLines[index]);
          if (message) messages.push(message);
        }
        const snapshot = JSON.stringify({ type: 'transcript', messages: messages.reverse() });
        if (!stopped && snapshot !== previousMessages) publish(snapshot);
        previousMessages = snapshot;
        previousFile = version;
        warned = false;
      } finally {
        await file.close();
      }
    } catch (error) {
      if (!warned && !stopped && (configuredPath || error.code !== 'ENOENT')) {
        console.warn('VRBridge transcript could not be read:', error.code ?? error.name);
        warned = true;
      }
      clearTranscript();
    } finally {
      if (!stopped) timer = setTimeout(poll, 1000).unref();
    }
  }
  void poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

function readMessage(line) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return;
  }
  const { payload } = entry ?? {};
  const role = payload?.role;
  if (role !== 'user' && role !== 'assistant') return;

  let text;
  if (entry.type === 'realtime_item' && payload.type === 'transcript_segment') {
    text = payload.text;
  } else if (entry.type === 'response_item' && payload.type === 'message') {
    if (role === 'assistant' && payload.phase !== 'final_answer') return;
    if (!Array.isArray(payload.content)) return;
    text = payload.content
      .filter(part => part?.type === 'input_text' || part?.type === 'output_text')
      .map(part => part.text)
      .join('\n');
    if (role === 'assistant' && /^\[(?:STATUS|COMPLETE)\]/.test(text)) return;
    if (role === 'user' && /^\s*(?:<realtime_delegation>|# AGENTS\.md instructions|<environment_context>)/.test(text)) return;
  }
  if (typeof text === 'string' && text.trim()) return { role, text: text.trim().slice(-maxMessageLength) };
}
