import * as THREE from 'three';
import { UIModel } from '../vendor/tactile/core.js';
import { XRRenderer } from '../vendor/tactile/xr.js';
import { heightRange } from './settings.js';
import { createTranscriptPanel } from './transcript.js';

const unit = 0.0014;
const panelDistance = 1.55;
const rightColumnWidth = 784;
const navWidth = 184;
const columnGap = 24;
const transcriptInset = 12;

export function placeSettings(anchor, head) {
  anchor.position.copy(head.position);
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(head.orientation);
  const yaw = Math.hypot(forward.x, forward.z) < 1e-4 ? 0 : Math.atan2(-forward.x, -forward.z);
  anchor.rotation.set(0, yaw, 0);
  anchor.translateZ(-panelDistance);
}

function profileText(profile) {
  const status = 'Paused while settings are open';
  if (!profile?.frameCount) return status + '\nClose settings to collect a fresh sample.';
  const duration = value => value === null ? '—' : value.toFixed(2) + ' ms';
  const metrics = values => [values?.median, values?.p95, values?.worst]
    .map(value => duration(value ?? null)).join('   /   ');
  const count = value => value?.toLocaleString('en-US') ?? '—';
  const source = profile.source === 'xr' ? 'XR' : 'Desktop';
  const rate = profile.refreshRateHz === null ? '' : '  ·  ' + profile.refreshRateHz + ' Hz';
  return [
    status,
    source + rate + '  ·  Last ' + profile.windowMs / 1000 + ' s',
    count(profile.frameCount) + (profile.frameCount === 1 ? ' scene frame' : ' scene frames'),
    'Frame interval  ·  median / p95 / worst',
    metrics(profile.frameIntervalMs),
    'CPU callback  ·  median / p95 / worst',
    metrics(profile.cpuFrameMs),
    'Estimated missed frames   ' + count(profile.estimatedMissedFrames),
    'Draw calls   ' + count(profile.drawCalls) + '       Triangles   ' + count(profile.triangles),
    'Managed mesh instances   ' + count(profile.instances),
    'Shadow draws   ' + count(profile.shadowDrawCalls) + '   ·   ' + (profile.shadowUpdatesHz ?? 0).toFixed(1) + ' updates/s',
    'Shadow CPU   ' + metrics(profile.shadowCpuMs),
  ].join('\n');
}

export function createAdminSettings({ settings, commitSettings, profiler }) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#000000');
  const frameRoot = new THREE.Group();
  frameRoot.matrixAutoUpdate = false;
  const anchor = new THREE.Group();
  scene.add(frameRoot);
  frameRoot.add(anchor);
  const identity = new THREE.Matrix4();
  const origin = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const beam = new THREE.Line(
    new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3)),
    new THREE.LineBasicMaterial({ color: '#70e0bd' }),
  );
  beam.frustumCulled = false;
  beam.visible = false;
  frameRoot.add(beam);
  const beamPositions = beam.geometry.attributes.position;

  const transcript = createTranscriptPanel();
  transcript.mesh.position.set((navWidth + columnGap) * unit / 2, -44 * unit / 2, 0.004);
  transcript.mesh.scale.setScalar((rightColumnWidth - 2 * transcriptInset) * unit /
    transcript.mesh.geometry.parameters.width);
  anchor.add(transcript.mesh);
  let messages = [];
  let transcriptDirty = false;

  let draft;
  const tabs = [
    {
      id: 'vr', label: 'VR',
      controls: [{
        id: 'height', type: 'slider', label: 'Height offset',
        width: rightColumnWidth, height: 76, fontSize: 27,
        ...heightRange, value: settings.heightOffset, format: value => value.toFixed(2) + ' m',
        onChange(value) { draft.heightOffset = value; },
      }],
    },
    {
      id: 'debug', label: 'Debug', show: visible => { if (visible) refreshProfile(); },
      controls: [
        { id: 'profile', type: 'label', width: rightColumnWidth, height: 380, fontSize: 23 },
        {
          id: 'resetProfile', type: 'button', label: 'Reset', width: 180, height: 58, fontSize: 25,
          enabled: Boolean(profiler),
          onActivate() {
            profiler.reset();
            refreshProfile();
          },
        },
      ],
    },
    { id: 'console', label: 'Console', controls: [], show: showTranscript },
  ];
  let open = false;
  let placed = false;
  let waitingForRelease = true;
  let savedVRTab;
  const model = new UIModel({
    id: 'settings', type: 'panel', label: 'Admin Settings',
    width: 1040, height: 820, padding: 24, fontSize: 31,
    children: [{
      id: 'columns', type: 'stack', direction: 'horizontal', padding: 0, gap: columnGap,
      children: [
        {
          id: 'tabs', type: 'radio', width: navWidth, fontSize: 22,
          theme: { controlHeight: 58 }, options: tabs.map(({ id, label }) => ({ value: id, label })),
          onChange: selectTab,
        },
        {
          id: 'content', type: 'stack', width: rightColumnWidth, height: 704, padding: 0,
          children: tabs.map(({ id, controls }, index) => ({
            id, type: 'stack', padding: 0, visible: index === 0, children: controls,
          })),
        },
      ],
    }],
  });
  const panel = new XRRenderer(model, THREE, { unit });
  anchor.add(panel.object);
  showTranscript(false);

  function refreshProfile() {
    model.update('profile', { label: profileText(profiler?.snapshot()) });
  }

  function showTranscript(visible) {
    transcript.mesh.visible = visible;
    if (visible && transcriptDirty) {
      transcript.update(messages);
      transcriptDirty = false;
    }
  }

  function selectTab(id) {
    for (const tab of tabs) {
      const selected = tab.id === id;
      model.update(tab.id, { visible: selected });
      tab.show?.(open && selected);
    }
  }

  function updateTranscript(snapshot) {
    messages = snapshot;
    transcriptDirty = true;
    showTranscript(transcript.mesh.visible);
  }

  function cancelPointer() {
    panel.removePointer('settings');
    beam.visible = false;
    waitingForRelease = true;
  }

  function setOpen(value, { desktop = false, discard = false } = {}) {
    if (open === value) return;
    open = value;
    placed = false;
    cancelPointer();
    if (open && desktop) {
      savedVRTab = model.get('tabs').value;
      model.setValue('tabs', 'console');
    } else if (!open && savedVRTab !== undefined) {
      model.setValue('tabs', savedVRTab);
      savedVRTab = undefined;
    }
    anchor.visible = false;
    selectTab(model.get('tabs').value);
    if (open) {
      draft = { ...settings };
      model.setValue('height', draft.heightOffset, { silent: true });
    } else {
      const changed = Object.keys(draft).some(key => !Object.is(draft[key], settings[key]));
      if (!discard && changed) commitSettings(draft);
      draft = undefined;
    }
  }

  function syncFrame(matrix) {
    if (frameRoot.matrix.equals(matrix)) return;
    frameRoot.matrix.copy(matrix);
    frameRoot.matrixWorldNeedsUpdate = true;
  }

  function updateXR(head, matrix, pose, pressed, dt) {
    if (!placed && head) {
      placeSettings(anchor, head);
      anchor.scale.setScalar(1);
      anchor.visible = placed = true;
    }
    syncFrame(matrix);
    if (!placed || !pose || pose.emulatedPosition) {
      if (beam.visible) cancelPointer();
      return;
    }
    if (!pressed) waitingForRelease = false;
    origin.copy(pose.transform.position).applyMatrix4(matrix);
    direction.set(0, 0, -1).applyQuaternion(pose.transform.orientation).transformDirection(matrix);
    const hit = panel.updatePointer('settings', origin, direction, pressed && !waitingForRelease, dt);
    const { position, orientation } = pose.transform;
    direction.set(0, 0, -1).applyQuaternion(orientation);
    origin.copy(position).addScaledVector(direction, hit.intersection?.distance ?? 3);
    beamPositions.setXYZ(0, position.x, position.y, position.z);
    beamPositions.setXYZ(1, origin.x, origin.y, origin.z);
    beamPositions.needsUpdate = true;
    beam.visible = true;
  }

  function updateDesktop(camera, dt) {
    placeSettings(anchor, { position: camera.position, orientation: camera.quaternion });
    anchor.scale.setScalar(Math.min(1, camera.aspect / 0.96));
    anchor.visible = true;
    syncFrame(identity);
    panel.tick(dt);
  }

  function desktopPointer(ray, pressed) {
    panel.updatePointer('settings', ray.origin, ray.direction, pressed);
  }

  return {
    scene, setOpen, updateXR, updateDesktop, desktopPointer, cancelPointer, updateTranscript,
    get open() { return open; },
  };
}
