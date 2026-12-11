# VRBridge handoff

Last updated December 10, 2026. Branch `main`. Version `0.2.9`.

Groups are saved scene entities with unique editable labels, configurable pivots, and independent animation. They can contain meshes, instance collections, and other groups. Adding and removing children preserve their evaluated world pivot positions and discard shear as needed. Ungroup moves direct children to the root, and subtree deletion is separate. See [object grouping](API.md#object-grouping) for operations, bounds, and transform spaces.

The project instructions now tell Codex when to group assemblies, how to label and inspect them, and when to use instance collections.

Restart the bridge and reload the viewer after updating. Prior scene formats load as root entities. The bridge saves grouping data in manifest format 3. Back up scene data before downgrading.

## Verification

- The grouping implementation passed all 21 automated tests, including nesting, label lookup, cycle rejection, independent playback, shear removal, bounds, subtree deletion, and instance data and hierarchy after restart.
- On Quest, verified the clock group moving and scaling on separate loops while the three hands kept rotating independently. The user confirmed playback resumed after reopening the viewer, and the second hand kept rotating when detached and followed the group again after reattachment.
- Git whitespace checks passed.

## Remaining work

- Exercise nested groups, grouped instance collections, and large animated collections on Quest.
- Check saved animation behavior across a bridge server restart on Quest.
- Expose headset rendering diagnostics, measure representative instance counts and mesh complexity, and exercise textured instances and geometry replacement on Quest.
- Finish Quest regression checks for the transcript toggle, spatial mark grid and cancellation, controller tracking, recentering, device-relative placement, and USB reattachment.
- Height-offset maps remain deferred.
