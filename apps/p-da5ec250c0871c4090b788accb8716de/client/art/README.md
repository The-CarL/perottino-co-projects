# Sunwell Junction presentation

`createArt(canvas)` consumes interpolated Flux Ridge snapshots. The world reads authoritative `MAP` footprints and uses the same 2D scales: game `(x,y)` is Three `(x,0,z)`; east is right and north is up. The orthographic camera centers on the local emitter at y=1.45, with an 18° tilt from vertical. `worldToScreen(x,y[,elevation])` and `screenToWorld(clientX,clientY[,elevation])` use CSS client coordinates and default to that emitter plane; `yScale` is the ground-plane projection ratio for screen-space input.

- `terrain.js`: seeded sandstone, meshed strata, permanent sun-warmed paving and floor stencils, low non-solid scatter, contact shading. Outer cliffs are outside play; reclaimed boulders inside play inherit four existing baffle footprints. No map or simulation writes.
- `industry.js`: distinctive station/collector profiles and roof hardware batched into two meshes. Solid art follows the map's collision rectangles; decorative light and ground paint do not block movement.
- `tank.js`: independently aimed emitters, recessed exact-color pilot armor, layered ceramics, moving track links, pulsing energy and shot recoil. +Z model forward; the gameplay-to-render yaw conversion happens in `index.js`.
- `effects.js`: pooled orbs, glows, hits, spawn/pickup rings, and trail particles. The server still decides collisions, damage, pickup availability and respawn. Reduced-motion preference disables shake, dust, and most expanding effects.
- `art.css`: noninteractive overhead pilot labels and HP bars. The canvas/context remains owned by the game shell; shell draws the reticle/sticks, and can swap to its 2D path after context loss. Call `dispose()` on replacement.

Rendering is local and deterministic with no asset fetches beyond the bundle. Static desktop sun shadows render once. Mobile/software use floor and projected contact shadows, a bounded backing resolution, actor culling and instanced effects. A 2D context is not needed on the game canvas; the atlas and halo textures use separate offscreen canvases.
