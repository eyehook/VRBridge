import { renderCapture } from './shadows.js';
import { captureOperation } from './api-schema.js';
import { PerspectiveCamera, WebGLRenderer } from 'three';
import { OperationError } from './operations.js';
import { sampleFrame } from './tracking.js';

export function registerScreenshot(registry, { renderer, rig, xrCamera, desktopCamera, getScene }) {
  let captureRenderer;
  const camera = new PerspectiveCamera(55, 16 / 9, 0.05, 50);

  async function upload(captureId) {
    const url = `/screenshot/${captureId}`;
    const signal = AbortSignal.timeout(45_000);
    try {
      if (renderer.xr.isPresenting) {
        const pose = await sampleFrame(renderer.xr, signal, sample => sample?.viewer);
        if (!pose) throw new Error('Headset tracking is unavailable.');
        rig.updateWorldMatrix(true, false);
        camera.matrix.fromArray(pose.transform.matrix).premultiply(rig.matrixWorld);
        camera.matrix.decompose(camera.position, camera.quaternion, camera.scale);
      } else {
        camera.position.copy(desktopCamera.position);
        camera.quaternion.copy(desktopCamera.quaternion);
        camera.scale.copy(desktopCamera.scale);
      }
      camera.far = renderer.xr.isPresenting ? xrCamera.far : desktopCamera.far;
      camera.updateProjectionMatrix();
      signal.throwIfAborted();
      if (!captureRenderer) {
        captureRenderer = new WebGLRenderer({ antialias: true });
        captureRenderer.setSize(1280, 720, false);
      }
      renderCapture(captureRenderer, getScene(), camera);
      const png = await new Promise(resolve => captureRenderer.domElement.toBlob(resolve, 'image/png'));
      if (!png) throw new Error('PNG encoding failed.');
      const response = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png, signal,
      });
      if (!response.ok) throw new Error(`Screenshot upload returned HTTP ${response.status}.`);
    } catch (error) {
      console.error('Screenshot failed:', error);
      await fetch(url, { method: 'DELETE', signal: AbortSignal.timeout(5000) }).catch(() => {});
    }
  }

  registry.registerDefinition(captureOperation,
    (_, signal, captureId) => {
      if (!captureId) throw new OperationError('EXECUTION_FAILED', 'The bridge did not allocate a screenshot.');
      setTimeout(() => {
        if (!signal.aborted) void upload(captureId);
      }, 0);
      return { captureId, status: 'pending' };
    });
}
