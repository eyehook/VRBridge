import { devices, poseOperation } from './api-schema.js';
import { Quaternion, Vector3 } from 'three';

const unavailable = Object.freeze({ available: false, position: null, orientation: null });
export function sampleFrame(xr, signal, readPose) {
  signal?.throwIfAborted();
  const session = xr.getSession();
  if (!xr.isPresenting || !session) return Promise.resolve(readPose(null));

  return new Promise((resolve, reject) => {
    function cleanup() {
      signal?.removeEventListener('abort', abort);
      session.removeEventListener('end', end);
    }
    function end() {
      cleanup();
      resolve(readPose(null));
    }
    function abort() {
      session.cancelAnimationFrame(handle);
      cleanup();
      reject(signal.reason);
    }
    const handle = session.requestAnimationFrame((_, frame) => {
      cleanup();
      try {
        const reference = xr.getReferenceSpace();
        // Use the renderer's current space, including any reference-space reset.
        resolve(readPose(reference && { frame, reference, viewer: frame.getViewerPose(reference) }));
      } catch (error) {
        reject(error);
      }
    });
    signal?.addEventListener('abort', abort, { once: true });
    session.addEventListener('end', end, { once: true });
  });
}

function serialize(pose, rig) {
  if (!pose) return unavailable;
  const position = new Vector3().copy(pose.transform.position);
  const orientation = new Quaternion().copy(pose.transform.orientation);
  if (rig) {
    position.applyMatrix4(rig.matrixWorld);
    orientation.premultiply(rig.quaternion);
  }
  return {
    available: true, position: position.toArray(), orientation: orientation.toArray(),
    emulatedPosition: pose.emulatedPosition,
  };
}

export function createTracking(registry, xr, rig) {
  function readTracking(sample) {
    const result = {
      timestamp: Date.now(),
      referenceSpace: 'local-floor',
      headset: serialize(sample?.viewer, rig),
      leftController: unavailable,
      rightController: unavailable,
    };
    if (sample) {
      for (const input of sample.frame.session.inputSources) {
        if (!input.gripSpace || (input.handedness !== 'left' && input.handedness !== 'right')) continue;
        const device = `${input.handedness}Controller`;
        if (!result[device].available) result[device] = serialize(sample.frame.getPose(input.gripSpace, sample.reference), rig);
      }
    }
    return result;
  }

  const sampleTracking = signal => sampleFrame(xr, signal, readTracking);

  registry.registerDefinition(poseOperation, (_, signal) => sampleTracking(signal));
  return sampleTracking;
}
