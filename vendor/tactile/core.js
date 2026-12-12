export const theme = {
  panel: '#172329', border: '#456069', text: '#eef8f5', surface: '#30474f',
  hover: '#41616a', pressed: '#244047', disabled: '#39464a', accent: '#70e0bd',
  fontSize: 17, controlWidth: 272, controlHeight: 44, padding: 16, gap: 8,
  radius: 7, depth: 8, depression: 5, duration: 65
};

const types = new Set(['button', 'checkbox', 'slider', 'radio', 'label', 'separator', 'spacer', 'stack', 'panel']);
const choices = node => node.type === 'radio' ? node.options?.map(option => option.value) : node.values;
export function normalize(node, value) {
  if (node.type === 'checkbox') {
    if (typeof value !== 'boolean') throw new TypeError('Expected a Boolean');
    return value;
  }
  if (node.type !== 'slider' && node.type !== 'radio') return value;
  const values = choices(node);
  if (values) {
    if (!values.length || new Set(values).size !== values.length ||
        values.some(item => typeof item !== 'string' && !Number.isFinite(item))) {
      throw new RangeError('Expected unique numeric or string choices');
    }
    if (!values.includes(value)) throw new RangeError('Unknown choice');
    return value;
  }
  const { min = 0, max = 1, step } = node;
  if (![min, max, max - min, value].every(Number.isFinite) || max <= min ||
      (step !== undefined && (!Number.isFinite(step) || step <= 0 || !Number.isFinite((max - min) / step)))) {
    throw new RangeError('Invalid numeric range, step, or value');
  }
  const clamped = Math.max(min, Math.min(max, value));
  if (step === undefined || clamped === min || clamped === max) return clamped;
  const digits = number => {
    const [decimal, exponent = 0] = String(number).split('e');
    return Math.max(0, (decimal.split('.')[1]?.length ?? 0) - Number(exponent));
  };
  const index = (clamped - min) / step;
  const rounded = min + Math.round(index + Math.min(1e-8, Number.EPSILON * Math.max(1, index) * 2)) * step;
  const precision = Math.max(digits(min), digits(step));
  const snapped = precision <= 100 ? Number(rounded.toFixed(precision)) : Number(rounded.toPrecision(16));
  return max - clamped < Math.abs(snapped - clamped) ? max : Math.max(min, Math.min(max, snapped));
}

export function fraction(node) {
  const values = choices(node);
  if (values) return values.indexOf(node.value) / Math.max(1, values.length - 1);
  return (node.value - (node.min ?? 0)) / ((node.max ?? 1) - (node.min ?? 0));
}

export function atFraction(node, fraction) {
  const position = Math.max(0, Math.min(1, fraction));
  const values = choices(node);
  if (values) return values[Math.round(position * (values.length - 1))];
  const min = node.min ?? 0;
  return normalize(node, min + position * ((node.max ?? 1) - min));
}

export const formatValue = node => String(node.format ? node.format(node.value) : node.value);

export class UIModel {
  #nodes = new Map();
  #listeners = new Set();
  #owners = new Map();
  constructor(tree) {
    this.root = this.#build(tree, null);
  }
  #build(spec, parent) {
    if (!types.has(spec.type) || typeof spec.id !== 'string' || !spec.id || this.#nodes.has(spec.id)) {
      throw new TypeError('Each element needs a valid type and unique ID');
    }
    const { children = [], ...properties } = spec;
    const node = { label: '', enabled: true, visible: true, ...properties, parent };
    if (node.type === 'radio' && !node.options?.length) throw new RangeError('Radio options are required');
    if (['radio', 'slider', 'checkbox'].includes(node.type)) {
      node.value = normalize(node, node.value ?? choices(node)?.[0] ?? (node.type === 'checkbox' ? false : node.min ?? 0));
    }
    this.#nodes.set(node.id, node);
    node.children = children.map(child => this.#build(child, node));
    return node;
  }
  get(id) {
    const node = this.#nodes.get(id);
    if (!node) throw new RangeError('Unknown control: ' + id);
    return node;
  }
  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  #publish(node, keys) {
    for (const listener of this.#listeners) listener(node, keys);
  }
  update(id, patch, { silent = false } = {}) {
    const node = this.get(id);
    for (const key of ['id', 'type', 'parent', 'children']) {
      if (Object.hasOwn(patch, key)) throw new TypeError('Immutable property: ' + key);
    }
    const candidate = { ...node, ...patch };
    if (candidate.type === 'radio' && !candidate.options?.length) throw new RangeError('Radio options are required');
    if (['checkbox', 'slider', 'radio'].includes(node.type)) candidate.value = normalize(candidate, candidate.value);
    const keys = [...new Set([...Object.keys(patch), 'value'])].filter(key => !Object.is(node[key], candidate[key]));
    if (!keys.length) return false;
    for (const key of keys) node[key] = candidate[key];
    for (const [owned, owner] of this.#owners) if (!this.available(owned)) owner.cancel();
    this.#publish(node, keys);
    if (!silent && keys.includes('value')) node.onChange?.(node.value, node);
    return true;
  }
  setValue(id, value, options) { return this.update(id, { value }, options); }
  available(node) {
    for (let current = node; current; current = current.parent) {
      if (!current.enabled || !current.visible) return false;
    }
    return true;
  }
  claim(node, owner) {
    if (!this.available(node) || this.#owners.has(node)) return false;
    this.#owners.set(node, owner);
    return true;
  }
  release(node, owner) {
    if (this.#owners.get(node) === owner) this.#owners.delete(node);
  }
  activate(node, option) {
    if (!this.available(node)) return;
    if (node.type === 'button') node.onActivate?.(node);
    if (node.type === 'checkbox') this.setValue(node.id, !node.value);
    if (node.type === 'radio') this.setValue(node.id, option);
  }
}

export class Pointer {
  constructor(model, onState = () => {}) {
    this.model = model;
    this.onState = onState;
    this.down = false;
  }
  cancel() {
    if (!this.active) return;
    this.model.release(this.active.node, this);
    this.active = null;
    this.onState();
  }
  update(hit, pressed, position) {
    const hover = hit && this.model.available(hit.node) ? hit : null;
    if (hover !== this.hover) {
      this.hover = hover;
      this.onState();
    }
    const started = pressed && !this.down;
    this.down = pressed;
    if (started && hover && this.model.claim(hover.node, this)) {
      this.active = hover;
      this.onState();
    }
    const active = this.active;
    if (!active) return;
    const { node, option } = active;
    if (node.type === 'slider') {
      const value = position?.(active);
      if (Number.isFinite(value)) this.model.setValue(node.id, atFraction(node, value));
    } else if (active !== hover) {
      this.cancel();
    }
    if (!pressed && this.active === active) {
      this.cancel();
      if (node.type === 'slider') node.onCommit?.(node.value, node);
      else this.model.activate(node, option);
    }
  }
}
