import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { failure } from '../client/protocol.js';
import { sendJson } from './transport.js';

const directory = new URL('../screenshots/', import.meta.url);
const idPattern = '^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$';
const validId = new RegExp(idPattern);
const maxBytes = 5 * 1024 * 1024;
const captureTimeout = 60_000;
const statusLifetime = 10 * 60_000;
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const endChunk = Buffer.from('0000000049454e44ae426082', 'hex');

const statusOperation = {
  name: 'diagnostics.captureStatus',
  description: 'Read screenshot status and get the absolute Mac path when saved.',
  parameters: {
    type: 'object', properties: { captureId: { type: 'string', pattern: idPattern } },
    required: ['captureId'], additionalProperties: false,
  },
  response: {
    type: 'object', required: ['captureId', 'status'], additionalProperties: false,
    properties: {
      captureId: { type: 'string' }, status: { enum: ['pending', 'ready', 'failed'] },
      path: { type: 'string' }, error: { type: 'string' },
    },
  },
};

export function createScreenshots(transport) {
  const jobs = new Map();

  function finish(job, result) {
    job.status = result;
    job.expires = Date.now() + statusLifetime;
  }

  function prune() {
    const now = Date.now();
    for (const [id, job] of jobs) {
      if (job.uploading || job.expires > now) continue;
      if (job.status.status === 'pending') {
        finish(job, { captureId: id, status: 'failed', error: 'Capture expired.' });
      } else {
        jobs.delete(id);
      }
    }
  }

  async function execute(operation, params, signal) {
    if (operation === statusOperation.name) {
      const requestId = randomUUID();
      const { captureId } = params;
      if (Object.keys(params).length !== 1 || typeof captureId !== 'string' || !validId.test(captureId)) {
        return failure(requestId, 'INVALID_PARAMETERS', 'Provide a valid captureId.');
      }
      prune();
      const job = jobs.get(captureId);
      return job ? { requestId, success: true, result: job.status }
        : failure(requestId, 'CAPTURE_NOT_FOUND', 'No screenshot has that capture ID.');
    }
    if (operation !== 'diagnostics.capture') {
      const result = await transport.execute(operation, params, signal);
      if (operation === 'api.describe' && result.success && Array.isArray(result.result?.operations) &&
          result.result.operations.some(entry => entry?.name === 'diagnostics.capture')) {
        result.result.operations.push(statusOperation);
      }
      return result;
    }

    prune();
    const pending = [...jobs.values()].filter(job => job.status.status === 'pending').length;
    if (pending >= 4) return failure(null, 'BUSY', 'Too many screenshots are in progress.');
    if (jobs.size >= 256) {
      const oldest = [...jobs].find(([, job]) => job.status.status !== 'pending');
      jobs.delete(oldest[0]);
    }
    const captureId = randomUUID();
    const job = { status: { captureId, status: 'pending' }, expires: Date.now() + captureTimeout };
    jobs.set(captureId, job);
    const result = await transport.execute(operation, params, signal, captureId);
    if (!result.success && !job.uploading && job.status.status === 'pending') jobs.delete(captureId);
    return result.success ? { ...result, result: { captureId, status: 'pending' } } : result;
  }

  async function upload(request, response, captureId) {
    function reject(status, code, message) {
      if (!response.destroyed) sendJson(response, status, failure(null, code, message));
    }
    const origin = `${request.socket.encrypted ? 'https' : 'http'}://${request.headers.host}`;
    if (request.headers.origin !== origin) return reject(403, 'FORBIDDEN', 'Use the same-origin screenshot upload.');
    if (request.method !== 'POST' && request.method !== 'DELETE') {
      response.setHeader('Allow', 'POST, DELETE');
      return reject(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }
    prune();
    const job = validId.test(captureId) && jobs.get(captureId);
    if (!job) return reject(404, 'CAPTURE_NOT_FOUND', 'No screenshot has that capture ID.');
    if (job.uploading || job.status.status !== 'pending') {
      return reject(409, 'CAPTURE_CLOSED', 'This screenshot is already being saved or has finished.');
    }
    if (request.method === 'DELETE') {
      finish(job, { captureId, status: 'failed', error: 'The browser could not render or upload the screenshot.' });
      return sendJson(response, 200, { success: true });
    }
    if (request.headers['content-type'] !== 'image/png') {
      return reject(415, 'UNSUPPORTED_CONTENT_TYPE', 'Upload raw image/png bytes.');
    }

    job.uploading = true;
    const timer = setTimeout(() => request.destroy(), Math.max(1, job.expires - Date.now()));
    const temporary = new URL(captureId + '.tmp', directory);
    try {
      const chunks = [];
      let length = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        length += chunk.length;
        if (length > maxBytes) {
          response.setHeader('Connection', 'close');
          finish(job, { captureId, status: 'failed', error: 'PNG exceeds 5 MiB.' });
          return reject(413, 'PAYLOAD_TOO_LARGE', job.status.error);
        }
        chunks.push(chunk);
      }
      const png = Buffer.concat(chunks, length);
      if (png.length < 45 || !png.subarray(0, 8).equals(signature) ||
          png.toString('ascii', 12, 16) !== 'IHDR' || !png.subarray(-12).equals(endChunk)) {
        finish(job, { captureId, status: 'failed', error: 'Upload is missing the required PNG headers or end marker.' });
        return reject(400, 'INVALID_PNG', job.status.error);
      }
      const stamp = new Date().toISOString().replaceAll(':', '-');
      const destination = new URL(`screenshot-${stamp}-${captureId}.png`, directory);
      await mkdir(directory, { recursive: true });
      await writeFile(temporary, png, { flag: 'wx' });
      await rename(temporary, destination);
      finish(job, { captureId, status: 'ready', path: fileURLToPath(destination) });
      if (!response.destroyed) sendJson(response, 201, { success: true });
    } catch (error) {
      console.error('Screenshot upload failed:', error.code ?? error.name);
      finish(job, { captureId, status: 'failed', error: 'The Mac could not receive or save the screenshot.' });
      reject(500, 'EXECUTION_FAILED', job.status.error);
    } finally {
      clearTimeout(timer);
      job.uploading = false;
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  return { execute, upload };
}
