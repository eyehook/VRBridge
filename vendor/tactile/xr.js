import { Pointer, formatValue, fraction, theme } from './core.js';
import { arrange, measure, styleFor } from './layout.js';

const liveKeys = new Set(['value', 'format', 'enabled', 'onActivate', 'onCommit', 'onChange', 'color']);
const textCanvas = () => document.createElement('canvas');
const thumbWidth = 18;
const thumbHeight = 18;
const faceLabelGap = 1;

function square(path, half) {
  path.moveTo(-half, -half);
  path.lineTo(half, -half);
  path.lineTo(half, half);
  path.lineTo(-half, half);
  path.closePath();
  return path;
}

export class XRRenderer {
  constructor(model, THREE, { id = model.root.id, theme: overrides = {}, unit = .001, createCanvas = textCanvas } = {}) {
    this.model = model;
    this.THREE = THREE;
    this.root = model.get(id);
    this.unit = unit;
    this.theme = { ...theme, ...overrides };
    this.createCanvas = createCanvas;
    this.object = new THREE.Group();
    this.content = new THREE.Group();
    this.object.add(this.content);
    this.box = new THREE.BoxGeometry(1, 1, 1);
    const colors = new Float32Array(24 * 3).fill(.65);
    colors.fill(1, 16 * 3, 20 * 3);
    this.box.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.plane = new THREE.PlaneGeometry(1, 1);
    this.hidden = new THREE.MeshBasicMaterial({ visible: false });
    this.materials = new Map();
    this.textures = new Map();
    this.targets = [];
    this.views = new Map();
    this.pointers = new Map();
    this.animating = new Set();
    this.hits = [];
    this.raycaster = new THREE.Raycaster();
    this.inverse = new THREE.Matrix4();
    this.localRay = new THREE.Ray();
    this.point = new THREE.Vector3();
    this.dirty = true;
    this.unsubscribe = model.subscribe((node, keys) => {
      if (keys.every(key => liveKeys.has(key) || (key === 'label' && !['label', 'panel', 'radio'].includes(node.type)) ||
        (key === 'label' && node.type === 'label' && node.width != null && node.height != null))) this.refresh(keys.includes('enabled') ? undefined : node);
      else this.dirty = true;
    });
    this.layout();
  }
  material(color) {
    if (!this.materials.has(color)) {
      this.materials.set(color, new this.THREE.MeshBasicMaterial({ color, vertexColors: true, toneMapped: false }));
    }
    return this.materials.get(color);
  }
  flatGeometry(shape) {
    const geometry = new this.THREE.ShapeGeometry(shape);
    const colors = new Float32Array(geometry.attributes.position.count * 3).fill(1);
    geometry.setAttribute('color', new this.THREE.BufferAttribute(colors, 3));
    return geometry;
  }
  roundedRect(width, height, radius) {
    const x = width / 2;
    const y = height / 2;
    const r = Math.max(0, Math.min(radius, x, y));
    const shape = new this.THREE.Shape();
    shape.moveTo(-x + r, -y);
    shape.lineTo(x - r, -y);
    shape.quadraticCurveTo(x, -y, x, -y + r);
    shape.lineTo(x, y - r);
    shape.quadraticCurveTo(x, y, x - r, y);
    shape.lineTo(-x + r, y);
    shape.quadraticCurveTo(-x, y, -x, y - r);
    shape.lineTo(-x, -y + r);
    shape.quadraticCurveTo(-x, -y, -x + r, -y);
    return shape;
  }
  roundedSolid(parent, x, y, z, width, height, depth, radius, color) {
    const shape = this.roundedRect(width, height, radius);
    const geometry = new this.THREE.ExtrudeGeometry(shape, {
      depth, bevelEnabled: false, curveSegments: 5
    });
    geometry.translate(0, 0, -depth / 2);
    const normals = geometry.attributes.normal;
    const colors = new Float32Array(normals.count * 3);
    for (let i = 0; i < normals.count; i++) {
      const shade = .65 + .35 * Math.max(0, normals.getZ(i));
      colors.fill(shade, i * 3, i * 3 + 3);
    }
    geometry.setAttribute('color', new this.THREE.BufferAttribute(colors, 3));
    const mesh = new this.THREE.Mesh(geometry, this.material(color));
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }
  solid(parent, x, y, z, width, height, depth, color) {
    const mesh = new this.THREE.Mesh(this.box, this.material(color));
    mesh.scale.set(Math.max(1, width), Math.max(1, height), depth);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }
  text(parent, x, y, z, width, height, size, align = 'center') {
    const material = new this.THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false });
    const mesh = new this.THREE.Mesh(this.plane, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(Math.max(1, width), Math.max(1, height), 1);
    parent.add(mesh);
    return { mesh, material, width, height, size, align };
  }
  setText(label, value, color) {
    const { width, height, size, align, mesh, material } = label;
    const key = value ? JSON.stringify([value, color, width, height, size, align]) : null;
    if (key === label.key) return;
    this.releaseText(label);
    label.key = key;
    mesh.visible = Boolean(key);
    if (!material.map || !key) material.needsUpdate = true;
    material.map = null;
    if (!key) return;
    let cached = this.textures.get(key);
    if (!cached) {
      const canvas = this.createCanvas();
      const scale = Math.min(4, 2048 / Math.max(width, height, 1));
      canvas.width = Math.max(1, Math.ceil(width * scale));
      canvas.height = Math.max(1, Math.ceil(height * scale));
      const ctx = canvas.getContext('2d');
      ctx.scale(scale, scale);
      ctx.fillStyle = color;
      ctx.font = '700 ' + size + 'px system-ui, sans-serif';
      ctx.textAlign = align;
      ctx.textBaseline = 'middle';
      const lines = String(value).split('\n');
      const x = align === 'left' ? 2 : align === 'right' ? width - 2 : width / 2;
      lines.forEach((line, i) => ctx.fillText(line, x, height / 2 + (i - (lines.length - 1) / 2) * size * 1.15, Math.max(1, width - 4)));
      const texture = new this.THREE.CanvasTexture(canvas);
      texture.colorSpace = this.THREE.SRGBColorSpace;
      cached = { texture, references: 0 };
      this.textures.set(key, cached);
    }
    this.textures.delete(key);
    this.textures.set(key, cached);
    cached.references++;
    if (this.textures.size > 48) {
      for (const [candidate, entry] of this.textures) {
        if (entry.references) continue;
        entry.texture.dispose();
        this.textures.delete(candidate);
        if (this.textures.size <= 48) break;
      }
    }
    material.map = cached.texture;
  }
  releaseText(label) {
    const cached = this.textures.get(label.key);
    if (cached) cached.references--;
  }
  surface(view, x, y, z, width, height, option) {
    const mesh = new this.THREE.Mesh(this.plane, this.hidden);
    mesh.position.set(x, y, z);
    mesh.scale.set(width, height, 1);
    view.group.add(mesh);
    const hit = { node: view.node, mesh, option, view };
    mesh.userData.tactile = hit;
    this.targets.push(mesh);
    return hit;
  }
  button(view, x, y, width, height, option) {
    const { group, style } = view;
    const moving = new this.THREE.Group();
    moving.position.set(x, y, 0);
    group.add(moving);
    const base = this.roundedSolid(group, x, y, -style.depth / 2,
      width, height, style.depth, style.radius, style.border);
    const face = this.roundedSolid(moving, 0, 0, style.depth / 2,
      Math.max(1, width - 6), Math.max(1, height - 6), style.depth, style.radius - 3, style.surface);
    const checkbox = view.node.type === 'checkbox';
    const radio = view.node.type === 'radio';
    // Keep the face and caption distinguishable in each XR eye's depth buffer.
    const captionZ = style.depth + faceLabelGap;
    const inset = Math.min(12, width / 8);
    const size = Math.max(1, Math.min(view.fontSize * 1.2, height - 4, width / 2));
    const reserved = size + (radio ? Math.min(4, inset) : Math.min(16, width / 4));
    const label = checkbox || radio
      ? this.text(moving, (radio ? 1 : -1) * reserved / 2, 0, captionZ,
        width - 2 * inset - reserved, height, view.fontSize, 'left')
      : this.text(moving, 0, 0, captionZ, width - 12, height, view.fontSize);
    const hit = this.surface(view, x, y, captionZ + .15, width, height, option?.value);
    const button = { hit, moving, base, face, label, option };
    if (checkbox) {
      if (!this.checkboxOutline) {
        const outline = square(new this.THREE.Shape(), .5);
        outline.holes.push(square(new this.THREE.Path(), .43));
        this.checkboxOutline = this.flatGeometry(outline);
      }
      const right = width / 2 - inset - size / 2;
      const outline = new this.THREE.Mesh(this.checkboxOutline, this.material(style.text));
      outline.position.set(right, 0, captionZ);
      outline.scale.setScalar(size);
      moving.add(outline);
      button.outline = outline;
      button.checkmark = this.text(moving, right, 0, captionZ, size, height, size * .84);
    } else if (radio) {
      if (!this.radioGeometry) {
        const ring = new this.THREE.Shape().absarc(0, 0, .5, 0, 2 * Math.PI);
        ring.holes.push(new this.THREE.Path().absarc(0, 0, .4, 0, 2 * Math.PI));
        const dot = new this.THREE.Shape().absarc(0, 0, .25, 0, 2 * Math.PI);
        this.radioGeometry = { ring: this.flatGeometry(ring), dot: this.flatGeometry(dot) };
      }
      const left = -width / 2 + inset + size / 2;
      for (const part of ['ring', 'dot']) {
        const mark = new this.THREE.Mesh(this.radioGeometry[part], this.material(style.text));
        mark.position.set(left, 0, captionZ);
        mark.scale.setScalar(size);
        moving.add(mark);
        button[part] = mark;
      }
    }
    view.buttons.push(button);
  }
  build(node, rect) {
    const { x, y, width, height, title } = rect;
    const style = styleFor(node, this.theme, 'xr');
    const fontSize = node.fontSize ?? style.fontSize;
    const parent = this.views.get(node.parent);
    const panelDepth = parent ? parent.panelDepth + Number(parent.node.type === 'panel') : 0;
    const group = new this.THREE.Group();
    group.position.set(x + width / 2, -y - height / 2, 0);
    this.content.add(group);
    const view = { node, panelDepth, group, style, fontSize, buttons: [], labels: [] };
    this.views.set(node, view);
    const labelLift = node.type === 'slider' ? 0 : .01 / this.unit;
    const label = (x, y, z, ...args) => {
      const text = this.text(group, x, y, z + labelLift, ...args);
      view.labels.push(text);
      return text;
    };
    if (node.type === 'panel') {
      // Each panel backs its children without shifting the shared control plane.
      const borderFront = -2 / (2 * panelDepth + 1);
      const backgroundFront = -2 / (2 * panelDepth + 2);
      if (node.border !== false) this.solid(group, 0, 0, borderFront - 2, width + 2, height + 2, 4, style.border);
      if (node.background !== false) this.solid(group, 0, 0, backgroundFront - 1, width, height, 2, style.panel);
      if (title) label(0, height / 2 - (node.padding ?? style.padding) - title / 2, .25, width - 14, title, fontSize * 1.2);
    }
    if (node.type === 'label') {
      const align = { start: 'left', end: 'right', left: 'left', right: 'right' }[node.align ?? 'start'] ?? 'center';
      label(0, 0, .2, width, height, fontSize, align);
    }
    if (node.type === 'separator') this.solid(group, 0, 0, 0, width, height, 1, style.border);
    if (node.type === 'button' || node.type === 'checkbox') this.button(view, 0, 0, width, height);
    if (node.type === 'radio') {
      const horizontal = node.direction === 'horizontal';
      const titleHeight = node.label ? Math.min(style.controlHeight, height / 2) : 0;
      if (titleHeight) label(0, height / 2 - titleHeight / 2, .2, width, titleHeight, fontSize, 'left');
      const optionWidth = horizontal ? width / node.options.length : width;
      const optionHeight = (height - titleHeight) / (horizontal ? 1 : node.options.length);
      node.options.forEach((option, i) => this.button(view,
        horizontal ? -width / 2 + (i + .5) * optionWidth : 0,
        height / 2 - titleHeight - (horizontal ? .5 : i + .5) * optionHeight,
        Math.max(1, optionWidth - 4), Math.max(1, optionHeight - 4), option));
    }
    if (node.type === 'slider') {
      let background = null;
      if (node.background !== false) {
        const shape = this.roundedRect(width, height, style.radius);
        background = new this.THREE.Mesh(this.flatGeometry(shape), this.material(style.surface));
        group.add(background);
      }
      const padding = Math.min(8, width / 4, height / 4);
      const innerWidth = width - 2 * padding;
      const trackY = -height / 2 + padding + thumbHeight / 2;
      const widthOfTrack = Math.max(1, innerWidth - thumbWidth * 1.2);
      this.solid(group, 0, trackY, .2, widthOfTrack, 8, 2, style.pressed);
      const handle = this.roundedSolid(group, 0, trackY, style.depth / 2,
        thumbWidth, thumbHeight, style.depth, Math.min(4, style.radius), style.accent);
      const hoverColor = new this.THREE.Color(style.accent).lerp(new this.THREE.Color(0xffffff), .25);
      const labelHeight = Math.max(1, height - 2 * padding - thumbHeight);
      // Text drawing reserves two units at each edge of its canvas.
      label(0, thumbHeight / 2, faceLabelGap, innerWidth + 4, labelHeight, fontSize, 'left');
      label(0, thumbHeight / 2, faceLabelGap, innerWidth + 4, labelHeight, fontSize, 'right');
      const hit = this.surface(view, 0, 0, style.depth + .3, width, height);
      hit.track = widthOfTrack;
      view.slider = { background, handle, hoverColor: '#' + hoverColor.getHexString(), track: widthOfTrack, hit };
    }
  }
  refresh(changed) {
    const changedView = this.views.get(changed);
    if (changed && !changedView) return;
    for (const view of changed ? [changedView] : this.views.values()) {
      const { node, labels, style, buttons, slider } = view;
      const enabled = this.model.available(node);
      const color = node.color ?? style.text;
      if (labels[0]) this.setText(labels[0], node.label, color);
      if (slider) {
        const active = enabled && this.active(slider.hit);
        const highlighted = enabled && (active || this.hovered(slider.hit));
        const scale = active ? 1.2 : 1;
        slider.handle.scale.set(scale, scale, 1);
        this.setText(labels[1], formatValue(node), style.accent);
        slider.handle.position.x = (fraction(node) - .5) * slider.track;
        slider.handle.material = this.material(enabled ? highlighted ? slider.hoverColor : style.accent : style.disabled);
      }
      for (const button of buttons) {
        const { hit, option, label, face, moving, outline, checkmark, ring, dot } = button;
        const selected = node.type === 'radio' && node.value === option.value;
        const caption = option ? String(option.label ?? option.value) : node.label;
        const surface = this.surfaceColor(hit, style, enabled);
        const foreground = surface === style.accent ? style.panel : color;
        this.setText(label, caption, foreground);
        if (ring) {
          ring.material = dot.material = this.material(foreground);
          dot.visible = selected;
        }
        if (checkmark) {
          outline.material = this.material(foreground);
          this.setText(checkmark, node.value ? '✓' : '', foreground);
        }
        face.material = this.material(surface);
        const target = this.active(hit) ? -Math.max(0, Math.min(style.depression, style.depth)) : 0;
        if (target !== (button.target ?? 0)) {
          button.target = target;
          button.start = moving.position.z;
          button.elapsed = 0;
          this.animating.add(button);
        }
      }
    }
  }
  active(hit) {
    for (const pointer of this.pointers.values()) if (pointer.active === hit) return true;
    return false;
  }
  hovered(hit) {
    for (const pointer of this.pointers.values()) if (pointer.hover === hit) return true;
    return false;
  }
  surfaceColor(hit, style, enabled) {
    if (!enabled) return style.disabled;
    if (this.active(hit) || this.hovered(hit)) return style.hover;
    return style.surface;
  }
  clear() {
    for (const view of this.views.values()) {
      view.slider?.background?.geometry.dispose();
      view.slider?.handle.geometry.dispose();
      for (const label of view.labels) { this.releaseText(label); label.material.dispose(); }
      for (const { base, face, label, checkmark } of view.buttons) {
        base.geometry.dispose();
        face.geometry.dispose();
        this.releaseText(label);
        label.material.dispose();
        if (checkmark) { this.releaseText(checkmark); checkmark.material.dispose(); }
      }
    }
    this.content.clear();
    this.animating.clear();
    this.views.clear();
    this.targets.length = 0;
  }
  layout() {
    if (!this.dirty) return;
    this.dirty = false;
    this.clear();
    this.content.visible = this.root.visible;
    if (!this.root.visible) {
      for (const pointer of this.pointers.values()) { pointer.cancel(); pointer.hover = null; }
      return;
    }
    const box = measure(this.root, node => styleFor(node, this.theme, 'xr'));
    arrange(box, (node, rect) => this.build(node, rect));
    const resolve = hit => {
      if (!hit || !this.model.available(hit.node)) return null;
      const view = this.views.get(hit.node);
      return view?.slider?.hit ?? view?.buttons.find(button => button.hit.option === hit.option)?.hit ?? null;
    };
    for (const pointer of this.pointers.values()) {
      pointer.hover = resolve(pointer.hover);
      if (!pointer.active) continue;
      const replacement = resolve(pointer.active);
      if (replacement) pointer.active = replacement;
      else pointer.cancel();
    }
    this.content.scale.setScalar(this.unit);
    this.content.position.set(-box.width * this.unit / 2, box.height * this.unit / 2, 0);
    this.refresh();
  }
  tick(deltaSeconds = 0) {
    this.layout();
    for (const button of this.animating) {
      const duration = button.hit.view.style.duration;
      button.elapsed += Math.max(0, deltaSeconds) * 1000;
      const t = duration > 0 ? Math.min(1, button.elapsed / duration) : 1;
      button.moving.position.z = button.start + (button.target - button.start) * (1 - (1 - t) ** 2);
      if (t === 1) this.animating.delete(button);
    }
  }
  track(hit) {
    const group = hit.view.group;
    this.inverse.copy(group.matrixWorld).invert();
    this.localRay.copy(this.raycaster.ray).applyMatrix4(this.inverse);
    const { origin, direction } = this.localRay;
    if (Math.abs(direction.z) < 1e-8) return;
    const distance = (hit.mesh.position.z - origin.z) / direction.z;
    if (distance < 0) return;
    return .5 + this.localRay.at(distance, this.point).x / hit.track;
  }
  updatePointer(id, origin, direction, pressed, deltaSeconds = 0) {
    this.tick(deltaSeconds);
    this.object.updateWorldMatrix(true, true);
    const ray = this.raycaster.ray;
    ray.origin.copy(origin);
    ray.direction.copy(direction).normalize();
    this.hits.length = 0;
    this.raycaster.intersectObjects(this.targets, false, this.hits);
    let intersection = null;
    for (const hit of this.hits) {
      if (this.model.available(hit.object.userData.tactile.node)) { intersection = hit; break; }
    }
    let pointer = this.pointers.get(id);
    if (!pointer) {
      pointer = new Pointer(this.model, () => this.refresh());
      pointer.positionFor = hit => this.track(hit);
      pointer.result = { interacting: false, intersection: null };
      this.pointers.set(id, pointer);
    }
    pointer.update(intersection?.object.userData.tactile, Boolean(pressed), pointer.positionFor);
    pointer.result.interacting = Boolean(pointer.active || pointer.hover);
    pointer.result.intersection = intersection;
    return pointer.result;
  }
  removePointer(id) {
    this.pointers.get(id)?.cancel();
    this.pointers.delete(id);
    this.refresh();
  }
  dispose() {
    for (const pointer of this.pointers.values()) pointer.cancel();
    this.pointers.clear();
    this.unsubscribe();
    this.clear();
    this.object.removeFromParent();
    this.box.dispose();
    this.plane.dispose();
    this.checkboxOutline?.dispose();
    this.radioGeometry?.ring.dispose();
    this.radioGeometry?.dot.dispose();
    this.hidden.dispose();
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
    for (const entry of this.textures.values()) entry.texture.dispose();
    this.textures.clear();
    this.hits.length = 0;
  }
}
