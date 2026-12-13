# Bathysphere authoring notes · 0.2.42

All workarounds use the public API. Three.js runs offline to generate assets. The stock viewer runs the saved scene without a helper. No viewer hooks or storage edits.

## Responsiveness follow-up · implemented

A follow-up dive showed that moving all animals in a zone together still caused long pauses followed by rapid departures. The scene now gives each of 22 swimmers or schools a staggered vertical track. A 220 m depth interval maps to 22 m of steady travel, with a step outside the viewing cone. This adds 18 empty groups and 18 tracks, with no additional fish meshes. A reusable wrapped position curve with a phase offset could simplify similar scenes.

The earlier Quest sample sustained 90 Hz for 15 seconds with zero estimated missed frames. It did not measure input latency. The jellyfish group stayed level for about 42 seconds during descent, making movement hard to perceive.

- **HIGH · Continuous input and shared playback.** One saved control now integrates the two signed button rates and samples 25 tracks. Reversal preserves depth. This removes all 182 triggers, 10 volumes and four empty groups. Nearby particles now travel at 1.25 m/s during a full-rate dive and habitats shift throughout their depth ranges.
- **MEDIUM · Diagnostics.** Contact, activation, processing and first changed property timestamps separate mechanical travel from viewer delay. The last measurement excludes headset presentation. Repeat the Quest test at both a middle depth and a limit.
- **MEDIUM · Batching.** A reversal previously required 16 playback actions. Ordinary action lists and the new batch operation now share one time anchor and update playback slots without rebuilding the index. The new depth control avoids those action lists entirely.

See [bounded controls](API.md#bounded-controls-and-reversible-playback) for the current API. The findings below describe the original evaluation.

## HIGH · Missing continuous input and state

The two plungers need a clamped integrator driven by descend minus ascend. Press, release and cancel are excellent for discrete actions, but there is no shared scalar or arithmetic in trigger lists. Even animation.resume only runs forward. The first build polled both pressable states externally. Version 0.2.40 instead used two nested empty groups whose signed offsets cancel when both plungers are held. Press, release and cancel seek these offsets. A spatial comparison with an animated carriage selects pause, resume or reversal. A bounded scalar with signed rates and track bindings would simplify this.

## HIGH · Animation composition and performance

The dial, sea color, drifting particles and habitats need reversible playback. animation.follow synchronizes paths, but ordinary tracks only run forward. The previous generator mirrored the curves and used paired banks of spatial triggers to seek the opposite leg at a nearby checkpoint. Reversing can shift depth by up to 25 m. The mechanism consumes 182 of 256 triggers, including 176 spatial pairs tested in the viewer. A shared playback group with a signed rate would remove those tests and preserve exact depth on reversal.

## LOW · Spatial boundary precision

A bottom stop centered at 300.05 with width 0.1 failed to register the point at 300 in desktop testing. The computed distance slightly exceeded the half width. Moving the center to 300.049 leaves a small interior margin and reliably pauses all eight tracks. Document boundary tolerances for authors placing endpoint sensors.

## MEDIUM · Authoring ergonomics

A multi-part ship needs IDs before wiring children. validateBatch supports aliases for 64 rows but live creation is individual. The generator resolves references and writes sequentially, so an interrupted install can leave partial work. An atomic applyBatch with the same alias syntax would help. Content-addressed VRBM uploads and disconnected authoring already make iteration practical.

## HIGH · Missing lighting and environmental controls

The vessel needs pools of amber light, a searchlight and depth fog. Mesh materials support color, roughness, metalness and opacity. I found no authored light, emissive channel, fog or ambient-intensity binding. The generator paints lamp falloff on vertices. A tinted gradient behind the fish suggests extinction and sunlight. Soft additive particles draw the observation beam. This costs one extra emitter and cannot light a passing fish or attenuate it by distance. An optional fog color and density plus emissive material color would benefit enclosed scenes without requiring shadow maps.

## MEDIUM · Geometry and performance

An articulated school needs independent phase and direction. Collections reuse geometry but their tracks affect the entire collection. The 56 marine entities take 62 loop tracks even with rigid distant shoals and shared geometry uploads. All four habitats stay allocated and animated while offscreen. Consider per-instance phase offsets for one shared loop and expose active versus culled counts in profiling. Desktop captures verify appearance only. Quest CPU and fill costs remain unmeasured.

## MEDIUM · Missing labels

The gauge needs a numbered arc and readable legends. VRBM accepts colored triangles but there is no scene text operation. Three.js font outlines become baked faces on the panel, increasing the vertex budget and requiring a rebuild to change units. An atlas-backed text mesh would also help signs and instrument panels.

## LOW · Documentation and diagnostics

The action table says animation ID while ordinary animation controls take id. A temporary seek actually takes `{type:'animation.seek',target:track.id,time:1.5}` in action.execute. A matching example beside the playback table would save a schema lookup. Authors must also unwrap pressable.list entries via definition.name, while animation.list exposes targetId directly. Documenting list response examples together would simplify reconnect logic.

## LOW · Optional enhancements

The open aperture avoids another transparent surface over the particle layers. No sorting defect was observed or assumed. An optional example showing supported transparent draw ordering would help authors decide whether to add glass. I found no audio operation for a mechanical click. The moving caps provide silent feedback with no additional runtime cost. A reusable one-shot sound action could serve many controls.

## What worked well

- Physical travel, threshold and spring return are independent. The tilted console uses a 24 mm stroke with a 14 mm activation threshold. Inspect exposes activation separately from contact and depression.
- Parent-relative offsets keep wing beats, swimming paths and vertical habitat motion independent. Color interpolation in linear RGB gives a smooth descent.
- Prewarming makes snow visible immediately. Fixed capacities of 600 and 80 bound the two emitters. The repeating mesh band supplies reversible motion without respawning particles.
- Native save and restart restored 73 entities, 62 playing loops, ten control and depth tracks, 182 triggers and both pressables. diagnostics.capture made it practical to check the needle against different populations. No confirmed core bugs surfaced in desktop testing.
