import * as THREE from 'three';

const columns = 80;
const rows = 40;
const fontSize = 24;
const rowHeight = 29;
const padding = 20;

const worldUp = new THREE.Vector3(0, 1, 0);

export function placeTranscript(anchor, head, rig) {
  anchor.position.copy(head.position).applyMatrix4(rig.matrixWorld);
  const orientation = new THREE.Quaternion().copy(head.orientation).premultiply(rig.quaternion);
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(orientation);
  if (Math.hypot(forward.x, forward.z) < 1e-4) {
    forward.set(0, 0, -1).applyQuaternion(rig.quaternion);
  }
  // Keep the text upright against the floor and use only the opening heading.
  anchor.quaternion.setFromAxisAngle(worldUp, Math.atan2(-forward.x, -forward.z));
}

export function createTranscriptPanel() {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  const font = `${fontSize}px monospace`;
  context.font = font;
  canvas.width = Math.ceil(context.measureText('M').width * columns) + 2 * padding;
  canvas.height = rows * rowHeight + 2 * padding;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const width = 1.38;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(width, width * canvas.height / canvas.width),
    new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }),
  );
  mesh.position.z = -1.45;

  function update(messages) {
    const lines = messages.flatMap(({ role, text }) =>
      wrap(text).map(line => ({ role, line }))).slice(-rows);
    context.fillStyle = '#000000';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.font = font;
    context.textBaseline = 'middle';
    if (lines.length === 0) {
      context.fillStyle = '#ffffff';
      context.fillText('No transcript yet.', padding, padding + rowHeight / 2);
    }
    lines.forEach(({ role, line }, index) => {
      const top = padding + index * rowHeight;
      if (role === 'user') {
        context.fillStyle = '#10294d';
        context.fillRect(0, top, canvas.width, rowHeight);
      }
      context.fillStyle = '#ffffff';
      context.fillText(line, padding, top + rowHeight / 2);
    });
    texture.needsUpdate = true;
  }

  update([]);
  return { mesh, update };
}

function wrap(text) {
  const lines = [];
  for (const paragraph of text.split(/\r?\n/)) {
    const chars = Array.from(paragraph.replace(/\t/g, '    '));
    while (chars.length > columns) {
      const space = chars.lastIndexOf(' ', columns);
      const end = space > 0 ? space : columns;
      lines.push(chars.splice(0, end).join(''));
      if (space > 0) chars.shift();
    }
    lines.push(chars.join(''));
  }
  return lines;
}

export function pollTranscript(version, update) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer;
  let previous;

  async function refresh() {
    try {
      const response = await fetch('/transcript', {
        headers: { 'X-VRBridge-Client': '1', 'X-VRBridge-Version': version },
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      });
      if (!response.ok) throw new Error('Transcript request failed.');
      const snapshot = await response.text();
      if (!signal.aborted && snapshot !== previous) {
        update(JSON.parse(snapshot).messages);
        previous = snapshot;
      }
    } catch {
      if (!signal.aborted && previous !== undefined) {
        update([]);
        previous = undefined;
      }
    } finally {
      if (!signal.aborted) timer = setTimeout(refresh, 1000);
    }
  }

  void refresh();
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}
