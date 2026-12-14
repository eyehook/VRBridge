# Sound effects in VRBridge 0.2.95

December 14, 2026. Apple M2, macOS, headless Chrome 158. Run `node benchmarks/sound.js` with Chrome installed in Applications. The benchmark uses an isolated profile, a temporary loopback server, muted output and automatic audio activation.

Chrome decoded the generated mono PCM WAV and silent MP3 fixtures. Sixteen looping HRTF sources shared one decoded tone. Updating the listener and 16 moving panners took **0.020 ms median and 0.030 ms p95** per update across 100 timed groups of 100 updates after 30 warmup groups. The fixture supplies matrices directly. These numbers cover JavaScript and audio parameter submission. They exclude scene hierarchy evaluation, decoding, the audio mixing thread and device latency.

A separate offline stereo render of a single off-center source produced nonzero energy in both channels. Automated viewer tests cover activation denial, controller and pressable events, tracking interruptions, animated parents, channel replacement, cleanup and offline restore.

Quest verification remains open. Test activation through Enter VR, perceived direction while turning, simultaneous effects and recovery after tracking loss. Measure frame times, missed frames and press-to-audio latency with one and sixteen voices. The desktop numbers cannot predict those results.
