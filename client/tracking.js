import { devices, parentSnapshotOperation, poseOperation } from './api-schema.js';
import { Matrix4, Quaternion, Vector3 } from 'three';

import { createParentFrame, parentReferences } from './parenting.js';

const controllerReferences = { left: 'leftController', right: 'rightController' };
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

export function createParentTracking(registry, rig, camera, getSceneFrame) {
  const frames = new Map([...parentReferences, 'leftControllerRay', 'rightControllerRay'].map(reference => [reference, {
    matrix: new Matrix4(), yawMatrix: new Matrix4(), heading: {}, status: 'unavailable', sampledAt: null,
  }]));
  const effectiveFrame = createParentFrame();
  const position = new Vector3();
  const orientation = new Quaternion();
  const unit = new Vector3(1, 1, 1);
  let timestamp = Date.now();
  const deltaMatrix = new Matrix4();

  function record(entry, transform, tracked, emulated = false) {
    position.copy(transform.position);
    orientation.copy(transform.orientation ?? transform.quaternion);
    if (tracked) {
      position.applyMatrix4(rig.matrixWorld);
      orientation.premultiply(rig.quaternion);
    }
    entry.matrix.compose(position, orientation, unit);
    effectiveFrame(entry.matrix, 'yaw', entry.heading, entry.yawMatrix);
    entry.status = 'current';
    entry.emulated = emulated;
    entry.sampledAt = timestamp;
  }

  registry.registerDefinition(parentSnapshotOperation, () => {
    const result = { timestamp, ...getSceneFrame() };
    for (const [reference, entry] of frames) {
      if (reference.endsWith('Ray')) continue;
      const { status, sampledAt, heading, matrix } = entry;
      if (sampledAt !== null) matrix.decompose(position, orientation, unit);
      unit.setScalar(1);
      result[reference] = {
        status, sampledAt, yaw: heading.angle ?? 0,
        position: sampledAt === null ? null : position.toArray(),
        orientation: sampledAt === null ? null : orientation.toArray(),
      };
    }
    return result;
  });

  function invalidate() {
    for (const entry of frames.values()) if (entry.status === 'current') entry.status = 'lastKnown';
  }

  return {
    frames, invalidate,
    rebase(immersive) {
      const player = frames.get('player');
      deltaMatrix.copy(player.matrix).invert().premultiply(rig.matrixWorld);
      record(player, rig, false);
      if (!immersive) return record(frames.get('headset'), camera, false);
      for (const [name, entry] of frames) {
        if (name === 'player' || entry.status !== 'current') continue;
        entry.matrix.premultiply(deltaMatrix);
        effectiveFrame(entry.matrix, 'yaw', entry.heading, entry.yawMatrix);
      }
    },
    translate(delta, immersive) {
      record(frames.get('player'), rig, false);
      if (!immersive) {
        record(frames.get('headset'), camera, false);
        return;
      }
      for (const reference of frames.keys()) {
        if (reference === 'player') continue;
        const entry = frames.get(reference);
        if (entry.status !== 'current') continue;
        for (const matrix of [entry.matrix, entry.yawMatrix]) {
          matrix.elements[12] += delta.x;
          matrix.elements[13] += delta.y;
          matrix.elements[14] += delta.z;
        }
      }
    },
    update(frame, reference, viewer) {
      timestamp = Date.now();
      invalidate();
      record(frames.get('player'), rig, false);
      if (!frame) record(frames.get('headset'), camera, false);
      else if (viewer) record(frames.get('headset'), viewer.transform, true);
      if (!frame || !reference) return;
      for (const input of frame.session.inputSources) {
        const entry = frames.get(controllerReferences[input.handedness]);
        if (entry && viewer && input.targetRayMode === 'tracked-pointer' && input.targetRaySpace) {
          const ray = frames.get(controllerReferences[input.handedness] + 'Ray');
          const pose = ray.status !== 'current' && frame.getPose(input.targetRaySpace, reference);
          if (pose) record(ray, pose.transform, true);
        }
        if (!entry || !input.gripSpace || entry.status === 'current') continue;
        const pose = frame.getPose(input.gripSpace, reference);
        if (pose) record(entry, pose.transform, true, pose.emulatedPosition);
      }
    },
  };
}
