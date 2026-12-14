# VRBridge handoff

December 14, 2026 · `main` · `0.2.109`

## Next step — Quest testing

All six group navigation milestones are implemented. **Quest qualification is pending.** This documentation update retires the planning files. The [API guide](API.md#group-navigation) and [qualification report](benchmarks/navigation-release.md) cover shipped behavior and measured limits.

1. Run `./start.sh` with the Quest connected over USB. Start with the [courtyard demo](API.md#try-the-courtyard) in a clean project. After the map loads, disconnect the bridge. The rover should finish the trip and light the green sphere exactly once.
2. Test a closing door. Expect one `blocked` event, then one `arrived` event on a new request after reopening. Compare `navigation.inspect.lastTerminal` with `trigger.inspect.last.match`. Reconnecting must not replay either event.
3. Follow the [Quest procedure](benchmarks/navigation-release.md#quest-procedure-and-release-gate). Compare navigation disabled, one traveler, eight simultaneous requests and repeated door closures. Record three 60-second runs per case. Investigate missed frames or input latency increases before release.

## Verified on the host

Version `0.2.108` passed 187 Node tests, including scene transfer, restart and offline travel. Chrome matched eight offline routes and expected movement at 60, 72 and 90 simulated Hz. On the 80 m map at 0.25 m spacing, occasional single-agent ticks exceeded the 11.1 ms frame budget at 90 Hz. The cause remains open. Compare with 0.5 m spacing on Quest.

## Scope

The viewer samples destinations once per request. A live obstruction stops travel until a new request. Continuous pursuit, automatic replanning, agent avoidance, moving support, elevators, traversal costs and authored links remain deferred. Use authored paths for scripted motion and player rides.
