# Proposal for particle bursts at contact points

December 14, 2026 · VRBridge 0.2.96 · Proposed API

The duck gallery currently emits sparks from an authored point on the front of each duck. A controller cast already reports the exact world-space intersection in `last.match.position`. A saved trigger needs a way to pass that position to a particle action during the same event.

## Proposed action

Add `particles.burst`. It takes the ID of an authored world-space particle emitter, a particle count, and either a literal world position or a reference to the current trigger match's position. A single emitter can supply the effect for every target.

```json
{
  "type": "particles.burst",
  "target": "object-impact-sparks",
  "count": 12,
  "position": { "ref": "contactPosition" }
}
```

- Resolve `contactPosition` from the current match on a controller cast-filter or motion collision trigger. Use the sampled world coordinates even if an earlier action has already moved the target. Reject the reference on other trigger sources and in manual invocation or standalone action batches. A literal `position: [x, y, z]` also works with `action.execute` for previewing the effect.
- Spawn the requested particles once, using the emitter's existing shape, direction, speed, lifetime, and appearance. The supplied point is the spawn origin. Shape and direction use world axes and unit scale for this action. For a point emitter, all particles begin at the contact coordinate. They then simulate independently of the target and emitter transform.
- Keep continuous emission independent. A burst can run with continuous emission disabled, and it does not restart the emitter clock, clear living particles, or change saved settings. Reject playback while the emitter is paused and report the reason.
- Start with a count limit of 256 per action, subject to the emitter's capacity. Reject invalid counts and non-world-space emitter targets during authoring and load. At runtime, use available slots without evicting live particles. Report the requested, spawned, and skipped counts, including when the buffer is full.

## Gallery binding

Use one shared, continuously disabled world-space emitter for the sparks. On each confirmed duck hit, play the fall animation, run the burst at the sampled contact point, and play the existing positional ping. This replaces the five pulse emitters and their timers. The invisible cast still selects the nearest duck, and the existing booth volumes can still occlude it.

## Architectural review and verification

- **Offline and portable.** Save the ordinary emitter and trigger action together. Resolve the match and spawn particles in the viewer. A fresh viewer restores the authored configuration without restoring live particles.
- **Declarative and reusable.** Use the same action for a cast against a duck, a collision with a ball, or a scripted effect at a supplied world point. A source must provide a contact position before it can use the reference. Execute bursts in existing trigger and action order and use the emitter's seeded random sequence for reproducibility.
- **Inspectable and validated.** Show the emitter link in `scene.summary` and `scene.dependencies`. Remove dependent burst actions when their emitter is deleted. Expose the latest burst position and counts in `particles.stats`, and report action failures in `trigger.inspect`.
- **Runtime cost.** Reuse existing particle slots and the collision or cast result. The action adds work proportional to the particles spawned and requires no extra spatial query. On Quest 3, measure frame time, missed frames, skipped births, and trigger-to-visible latency for 12 sparks per hit and for repeated bursts that fill the buffer. These measurements remain outstanding.
- **Acceptance tests.** Aim at different edges of a moving target and verify that particles originate at the reported intersection even as the target falls. Cover simultaneous hits, full capacity, offline replay, save and reload, invalid source references, and the literal-position preview.

See [segment casts](API.md#segment-casts-and-line-of-sight), [kinematic collision events](API.md#kinematic-motion-and-collision-events), and [particle emitters](API.md#particle-emitters).
