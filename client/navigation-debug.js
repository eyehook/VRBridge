import { BufferGeometry, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments } from 'three';
import { OperationError } from './operations.js';
import { validateGraph } from './navigation-format.js';
import { createRouter } from './navigation-route.js';

async function loadRouter(summary, { checksum, fingerprint }, signal) {
  const response = await fetch('/navigation/assets/' + checksum, { signal });
  if (!response.ok) throw new Error('Map download failed.');
  const bytes = await response.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (bytes.byteLength !== summary.byteLength ||
      Array.from(hash, n => n.toString(16).padStart(2, '0')).join('') !== checksum) throw new Error('Map checksum mismatch.');
  const graph = JSON.parse(new TextDecoder().decode(bytes));
  validateGraph(graph, summary, fingerprint);
  return createRouter(summary, graph);
}

function overlay({ bounds, layers, crossings, blocked }, route, resolution) {
  const group = new Group(), lines = new Map();
  group.name = 'Navigation debug';
  const size = Math.min(0.08, resolution * 0.18);
  const mix = (a, b, t) => a.map((v, i) => v + t * (b[i] - v));
  // Clip even long route segments that enter and exit the selected box.
  function line(color, a, b) {
    let low = 0, high = 1;
    for (let i = 0; i < 3; i++) {
      const delta = b[i] - a[i];
      if (!delta) {
        if (a[i] < bounds.min[i] || a[i] > bounds.max[i]) return;
        continue;
      }
      const t = (bounds.min[i] - a[i]) / delta, u = (bounds.max[i] - a[i]) / delta;
      low = Math.max(low, Math.min(t, u));
      high = Math.min(high, Math.max(t, u));
    }
    if (low >= high) return;
    if (!lines.has(color)) lines.set(color, []);
    lines.get(color).push(...mix(a, b, low), ...mix(a, b, high));
  }
  function marker(color, p, scale = 1) {
    for (let i = 0; i < 3; i++) {
      const a = p.slice(), b = p.slice();
      a[i] -= size * scale;
      b[i] += size * scale;
      line(color, a, b);
    }
  }
  for (const { from, to, allowed } of crossings) {
    line(allowed ? 0x49768d : 0xff4038, from, mix(from, to, allowed ? 0.5 : 0.28));
  }
  for (const { position, reachable } of layers) marker(reachable ? 0x35ff91 : 0xadb4ce, position);
  for (const p of blocked) marker(0xff4038, p);
  if (route) {
    const { resolvedStart, resolvedDestination, waypoints = [] } = route;
    const same = (p, q) => q && p.every((v, i) => v === q[i]);
    const start = waypoints.findIndex(p => same(p, resolvedStart));
    const end = waypoints.findLastIndex(p => same(p, resolvedDestination));
    for (let i = 1; i < waypoints.length; i++) {
      line(i <= start || i > end ? 0x23eaff : 0xffcc22, waypoints[i - 1], waypoints[i]);
    }
    for (const p of [route.start, route.destination]) marker(0xffffff, p, 1.6);
    for (const p of [resolvedStart, resolvedDestination]) if (p) marker(0x23eaff, p, 2);
  }
  for (const [color, positions] of lines) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    const material = new LineBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, toneMapped: false });
    const mesh = new LineSegments(geometry, material);
    mesh.renderOrder = 1000 + group.children.length;
    group.add(mesh);
  }
  return group;
}

export function createNavigationDebug(scene) {
  let maps = [], assets = [], active, request = 0;
  function release() {
    if (!active) return;
    scene.remove(active.group);
    for (const line of active.group.children) {
      line.geometry.dispose();
      line.material.dispose();
    }
    active = undefined;
  }
  function sync({ navigationMaps = [], navigationAssets = [] }) {
    maps = navigationMaps;
    assets = navigationAssets;
    if (active && !current(active.summary, active.asset)) release();
  }
  function current(summary, asset) {
    return maps.some(m => m.mapId === summary.mapId && m.generation === summary.generation && m.fresh) &&
      assets.some(a => a.mapId === summary.mapId && a.checksum === asset.checksum);
  }
  async function debug(params, signal) {
    const serial = ++request;
    if (!params.enabled) {
      release();
      return { enabled: false };
    }
    const { mapId, start } = params;
    const summary = maps.find(m => m.mapId === mapId);
    const asset = assets.find(a => a.mapId === mapId);
    if (!summary?.fresh || !asset) throw new OperationError('NAVIGATION_UNAVAILABLE', 'Fresh map unavailable in this viewer.');
    let router;
    try {
      router = active?.summary.mapId === mapId ? active.router : await loadRouter(summary, asset, signal);
    } catch (error) {
      signal?.throwIfAborted();
      throw new OperationError('NAVIGATION_UNAVAILABLE', error.message);
    }
    signal?.throwIfAborted();
    if (serial !== request || !current(summary, asset)) throw new OperationError('INTERRUPTED', 'Map or overlay selection changed.');
    const bounds = params.bounds ?? summary.bounds;
    const result = start && router.find({ ...params, diagnostics: bounds });
    const diagnostics = result ? result.diagnostics : router.inspect(bounds);
    if (result) delete result.diagnostics;
    const group = overlay(diagnostics, result, summary.resolution);
    release();
    scene.add(group);
    active = { router, group, summary, asset };
    return { enabled: true, mapId, generation: summary.generation, layerCount: diagnostics.layers.length,
      rejectedCount: diagnostics.crossings.filter(c => !c.allowed).length, ...(result && { route: result }) };
  }
  return { sync, debug };
}
