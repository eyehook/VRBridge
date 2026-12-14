// One second of 440 Hz mono PCM and five silent MPEG-1 Layer III frames.
export function tone() {
  const rate = 24000;
  const b = Buffer.alloc(44 + rate * 2);
  b.write('RIFF');
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(rate * 2, 40);
  for (let i = 0; i < rate; i++) b.writeInt16LE(Math.round(2000 * Math.sin(i * 880 * Math.PI / rate)), 44 + i * 2);
  return b;
}

export function silentMp3() {
  const b = Buffer.alloc(417 * 5);
  for (let i = 0; i < b.length; i += 417) b.writeUInt32BE(0xfffb90c0, i);
  return b;
}
