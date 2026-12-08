import * as THREE from '/three.module.js';

const columns = 80;
const rows = 40;
const fontSize = 24;
const rowHeight = 29;
const padding = 20;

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
  mesh.position.set(1.31, 1.55, -2.5);
  mesh.visible = false;

  function update(messages) {
    const lines = messages.flatMap(({ role, text }) =>
      wrap(text).map(line => ({ role, line }))).slice(-rows);
    mesh.visible = lines.length > 0;
    context.fillStyle = '#000000';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.font = font;
    context.textBaseline = 'middle';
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
