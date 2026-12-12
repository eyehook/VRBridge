import { normalize } from '../vendor/tactile/core.js';

export const settingsKey = 'vrbridge.settings';
export const heightRange = { min: 0, max: 2, step: 0.05 };

export function readSettings(getStorage = () => globalThis.localStorage) {
  try {
    const value = JSON.parse(getStorage().getItem(settingsKey))?.heightOffset;
    if (Number.isFinite(value)) return { heightOffset: normalize({ type: 'slider', ...heightRange }, value) };
  } catch {
    // Storage may be blocked, or the saved JSON may be malformed.
  }
  return { heightOffset: 0 };
}

export function saveSettings(settings, getStorage = () => globalThis.localStorage) {
  try {
    getStorage().setItem(settingsKey, JSON.stringify(settings));
  } catch {
    // The current viewer can still use the preference.
  }
}

export function applyHeightOffset(rig, heightOffset, groundY = 0) {
  // Locomotion translates X and Z and turns around world up.
  rig.position.y = groundY + heightOffset;
  rig.updateMatrixWorld(true);
}
