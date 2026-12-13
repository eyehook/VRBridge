# Orpheus · a seated bathysphere

The scene is installed in this workspace's standard local scene store. Connect your Quest over USB and run the existing launcher from the repository root.

```sh
./start.sh
```

Open the printed URL in the headset. Sit facing forward, recenter normally and enter VR in Default mode. The raised buttons sit at 1.22 m to match the tested hand positions. For desktop viewing use `./start.sh --desktop`.

Look down and push the green left plunger to ascend or the red right plunger to descend. Withdraw completely to stop. Holding both pauses the dive. Releasing one resumes the remaining direction. Try entering Admin during a dive to check cancellation.

A fresh viewer starts at 20 m. A full traverse takes four minutes, traveling 300 world meters vertically. Reversing preserves the exact depth. One bounded control moves the player rig and the attached cabin, drives the depth gauge, and changes the water color. Mote bands and habitats stay at fixed depths, and swimmers keep their local swimming animations. Use `control.list` to find the control, `control.inspect` to check depth and response timing, or `control.setValue` for a temporary preview.

## Rebuilding in a separate checkout

The ignored scene-data directory holds the saved scene. The JavaScript files here are offline authoring tools and tests only. To regenerate on a fresh checkout, install dependencies, start an empty desktop bridge with `PORT=8181 ./start.sh --desktop` and run `node examples/bathysphere/build.js` once. Different ports share storage within a checkout. The builder refuses nonempty scenes. Edit maxDepth and secondsToBottom in depth.js before generating to tune the dive.

Lighting and haze are approximations. The aperture is open, distant schools move as units, and there is no audio.
