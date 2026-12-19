# Audio

[API overview](../API.md) · [Sound effects](#sound-effects) · [Assets](#assets) · [Channels and spatial playback](#channels-and-spatial-playback) · [Diagnostics](#diagnostics)

## Sound effects

Upload a clip once, then reuse its `soundId` in saved triggers or temporary actions. To try a bell, change the path in the first request and substitute the returned ID in the remaining requests. Click the viewer or enter VR before playing audio.

```json
{"operation":"sound.upload","params":{"name":"Bell","path":"/Users/mm/Sounds/bell.wav"}}
```

```json
{"operation":"action.execute","params":{"actions":[{"type":"sound.play","soundId":"<soundId>","volume":0.6}]}}
```

```json
{"operation":"trigger.create","params":{"source":{"type":"controller","hand":"right","button":"primary","event":"press"},"actions":[{"type":"sound.play","soundId":"<soundId>"}]}}
```

For a physical button, use a pressable source. A sound anchored to the cap follows its evaluated pivot, including travel, parenting and animation.

```json
{"operation":"trigger.create","params":{"source":{"type":"pressable","pressable":"<pressable ID>","event":"press"},"actions":[{"type":"sound.play","soundId":"<soundId>","anchor":{"ref":"entity","id":"<cap ID>"}}]}}
```

### Assets

| Operation | Parameters and result |
| --- | --- |
| `sound.upload` | A case-insensitively unique `name` and absolute Mac file `path`. Returns `soundId`, `name`, `mimeType`, `duration` in seconds and `bytes`. MP3 duration uses encoded frame lengths and may include padding. |
| `sound.list` | No parameters. Returns the saved catalog sorted by name, including unused clips. |
| `sound.delete` | Takes and returns `{ "soundId": "<soundId>" }`. A saved trigger reference blocks deletion with `SOUND_IN_USE`. Otherwise the viewer stops voices using the deleted clip when it receives the change. |
| `sound.inspect` | No parameters. Returns the connected viewer's audio state, loaded assets, active voices and last error. |

Use mono or stereo PCM WAV (8, 16, 24 or 32 bits at 8–96 kHz) or MP3 (MPEG Layer III). Each clip can be up to 8 MiB and 30 seconds. The preloaded catalog holds up to 64 clips and 120 seconds in total. Upload before authoring a batch. The bridge checks file structure and copies the original bytes and metadata to `scene-data/sounds/`. Copy the entire scene-data directory to move a scene. The viewer decodes each asset once and shares it across voices. After loading, triggers and playback work offline.

Use `scene.dependencies` with `{"kind":"sound","id":"<soundId>"}` to find saved references. `scene.summary` includes sound IDs, channels and anchors in trigger actions. Cloning an assembly shares its audio assets and remaps internal anchors. Deleting an anchor stops its voices and removes dependent play actions. A trigger with no remaining actions is removed.

### Channels and spatial playback

```json
{"operation":"action.execute","params":{"actions":[{"type":"sound.play","soundId":"<soundId>","anchor":{"ref":"entity","id":"<motor ID>"},"volume":0.4,"channel":"motor","loop":true}]}}
```

```json
{"operation":"action.execute","params":{"actions":[{"type":"sound.stop","channel":"motor"}]}}
```

- `volume` is linear gain from 0 to 1, default 1. `loop` defaults to false. Unnamed one-shots can overlap. A loop requires a nonempty `channel` of at most 128 characters.
- Channel names are case-sensitive and shared across the viewer. Successful playback on an occupied channel replaces its current voice. Stopping an idle channel succeeds. For a held effect, bind stop to release and, for physical buttons, cancel.
- Up to 16 voices can play at once. At capacity a new voice fails with `VOICE_LIMIT`. Replacing a channel still works. Finished voices release their resources automatically.
- Omit `anchor` for listener-independent playback. Use an entity or group ID, or a reference such as `{"ref":"leftController"}`, for spatial audio. The listener follows the headset or desktop camera. Binaural direction uses the listener's orientation. Distance gain is 1 within one meter and decreases inversely with distance, reaching 0.5 at two meters.
- Starting without a current source or listener pose fails with `ANCHOR_UNAVAILABLE`. During tracking loss an existing spatial voice advances silently and resumes at its current playback position when tracking returns.
- Active voices are temporary. Reconnecting to the same bridge preserves playback. Reloading the viewer, connecting to a new bridge session or clearing the scene stops playback. The catalog survives `scene.clear`.

### Diagnostics

`sound.inspect` reports `source:"runtime"`, audio context `state`, `ready`, `assets`, `activeCount`, `limit`, `active` and `lastError`. Readiness requires a running context and successful decoding of the catalog. Each active row includes the clip ID, volume, loop flag, tracking mute flag and optional anchor and channel. `diagnostics.sceneLoad.sounds` reports per-asset load failures when a catalog is present.

If playback returns `AUDIO_BLOCKED`, interact with the viewer and retry. A blocked action is never queued for later replay. An unavailable clip returns `SOUND_UNAVAILABLE`. As with other actions, the first failure stops the ordered list. Put optional audio last when other actions must run even if playback fails. Check `trigger.inspect.last.error` for the affected step.
