# Recast Navigation JS 0.44.0

Pinned local copies from [recast-navigation-js](https://github.com/isaac-mason/recast-navigation-js).

- core.mjs is @recast-navigation/core 0.44.0 dist/index.mjs with the dynamic import redirected to ./wasm.mjs and the source map reference removed.
- wasm.mjs is @recast-navigation/wasm 0.44.0 dist/recast-navigation.wasm-compat.js with trailing whitespace removed from the header. It includes the WebAssembly bytes and upstream Recast, Detour and compression notices.

See LICENSE for the wrapper license. Keep the two versions matched. Change the immutable vendor path on upgrade. Recheck grid layout, layer byte planes, ownership and stored format before changing versions.
