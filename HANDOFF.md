# VRBridge handoff

Last updated December 9, 2026. Branch `main`. Version `0.1.22`.

This push updates the live operations instructions in `AGENTS.md`. On port 8080, Codex uses the literal absolute path to the preapproved `vrbridge-local` client for status checks and commands. Custom ports and compatibility routes the client does not expose use the printed loopback URL. The project instructions cover this workflow.

## Verification

- All 11 automated tests passed using the bundled Node runtime, including the loopback transport test.
- In the live voice session, the preapproved client read the confirmed mark, created a sphere and two cubes at marks, updated the nearest object to green, and verified the final object count.
- Git whitespace checks passed.

## Remaining Quest 3 verification

- Check the floor-to-center guide visually after reloading the Quest page. Exercise A cancellation in both phases, grip press and release, trigger holds, and loss and recovery of controller tracking.
- Walk, turn, and recenter while placing marks to check alignment with the floor and scene. Check that the confirmed mark remains after disconnecting and reconnecting the bridge without reloading the browser.
- Finish prior Quest regression checks for the transcript panel and B toggle, controller grips, fresh poses, screenshots, device-relative placement, and USB reattachment.
