# Spatial query measurements

Run `node benchmarks/spatial-queries.js` for a disposable in-memory scene. Each row uses 50 warmups and 500 timed calls. The timings include validation and in-process dispatch. They exclude transport, rendering and baking. The viewer uses fixed boxes on a 16-column grid. The ray and sphere sweep cross the first row. The 20 m square saved surface uses 0.2 m cells and a 0.3 m radius walker. Its wall search radius is 12 m.

Apple M2, Node 24.24.0, VRBridge 0.3.44. Values are milliseconds.

| Query | Colliders | p50 | p95 | p99 |
|---|---:|---:|---:|---:|
| Ray | 1 | 0.0115 | 0.0206 | 0.0490 |
| All hits | 1 | 0.0110 | 0.0185 | 0.0575 |
| Sphere sweep | 1 | 0.0128 | 0.0220 | 0.0345 |
| Ray | 32 | 0.0324 | 0.0429 | 0.0560 |
| All hits | 32 | 0.0431 | 0.0542 | 0.0910 |
| Sphere sweep | 32 | 0.0511 | 0.0627 | 0.0851 |
| Ray | 128 | 0.0588 | 0.0697 | 0.0906 |
| All hits | 128 | 0.0726 | 0.0844 | 0.1179 |
| Sphere sweep | 128 | 0.1426 | 0.1671 | 0.1911 |
| Surface ray | — | 0.0082 | 0.0176 | 0.0278 |
| Wall distance | — | 0.0234 | 0.0411 | 0.0768 |
| Surface move | — | 0.0062 | 0.0085 | 0.0132 |

Collider casts scan bodies directly so new colliders participate before the first simulation step. Visibility can exit on the first blocker. Clear sight lines incur the full scan. On Quest 3 repeat with 1, 8 and 32 simultaneous sight triggers, both blocked and clear, and measure frame times with rendering and physics active. Include compound and triangle mesh colliders before setting scene budgets.
