export function audio() {
  const xyz = () => ({ positionX: {}, positionY: {}, positionZ: {} });
  const node = () => ({ connect() {}, disconnect() {} });
  const sources = [], panners = [];
  return {
    state: 'suspended', sources, panners, destination: {},
    listener: { ...xyz(), forwardX: {}, forwardY: {}, forwardZ: {}, upX: {}, upY: {}, upZ: {} },
    async resume() { this.state = 'running'; },
    async decodeAudioData() { return {}; },
    createGain: () => ({ ...node(), gain: {} }),
    createPanner() {
      const panner = { ...node(), ...xyz() };
      panners.push(panner);
      return panner;
    },
    createBufferSource() {
      const source = { ...node(), start() { this.started = true; }, stop() { this.stopped = true; } };
      sources.push(source);
      return source;
    },
  };
}
