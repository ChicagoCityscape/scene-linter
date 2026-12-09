# scene-linter

Check a three.js scene for defects that are easy to miss until they show up in a render:

- **Signs** cut into or hidden by a structure (a post through the sign face, a wall flush with it, a beam in front of it)
- **People** standing in each other, in a wall, or off the floor
- **Floors** with small unintended steps where two walking surfaces meet (a 5 cm lip between two slabs that should be level)

It works on the scene's geometry and world matrices only, with no renderer, so it runs in a browser page (through the
CLI, with headless Chrome) or directly in Node with `three`.

License: [CC0 1.0](LICENSE) (public domain). Use it for anything, no attribution required.

## What it catches

Real defects from the scene it was written for: a proposed train station at Chicago Ave and Halsted St in
[a three.js cab-ride film](https://tunnel.stevevance.net/cabride/) of a regional rail tunnel in Chicago. Each was first
spotted by eye in a rendered video, then fixed. The linter now finds this kind of problem before a render.

| | Before | After |
|---|---|---|
| **Sign text hidden by a structure.** The sign hung 7 cm past one of its two posts, so the post hid the last letter, "d". The sign is now centered between its posts. | ![The sign reads "Chicago/Halstec": a post hides the final d](docs/images/sign-before.jpg) | ![The same sign, centered between its posts, reads "Chicago/Halsted"](docs/images/sign-after.jpg) |
| **A step between walking surfaces.** The station's floor followed the track's 1.4° sideways tilt, so where it met the sidewalk it stood 10 cm above it at one end and 12 cm below it at the other. The floor is now level and flush. | ![A visible lip and sloping edge where the paved floor meets the sidewalk](docs/images/floor-step-before.jpg) | ![The paved floor meets the sidewalk flush, with no edge](docs/images/floor-step-after.jpg) |
| **People colliding.** Two waiting passengers (left, in black) were placed inside each other. People are now placed at least the sum of their radii apart. | ![Two passengers on the platform merged into one figure](docs/images/people-before.jpg) | ![Passengers on the platform standing well apart](docs/images/people-after.jpg) |

The "before" images are frames from the rendered videos; the "after" images are stills of the fixed scene.

## Quick start

```sh
npm install
npm test                 # runs lintScene in Node on examples/scene.js
CHROME="/path/to/chrome" npm run example   # the CLI on examples/index.html
```

`npm run example` prints:

```
scene-lint: 3 issue(s) in 1 s  (triangles 52, ..., curbsSkipped 1, ...)

1. SIGN-CUT  plaza  —  2 x 0.5 m sign is cut through by another object (it reaches 5 cm behind and 5 cm in front), 25 cm in from the sign's edge
   at world -5.05, 2.26, 4.99
   - "post" MeshStandard #333333
2. PEOPLE-OVERLAP  plaza  —  person 1 and person 2 0.30 m apart (their radii add to 0.60 m); 40 vertices of one inside the other's outline
   ...
3. FLOOR-STEP  plaza  —  step of 5.0 cm (5.0-5.0) between walking surfaces, along 18.25 m (73 samples), x -0.11 to -0.11, z -8.99 to 9.01
   - upper: "slab B" MeshStandard #99aabb
   - lower: "slab A" MeshStandard #bbbbbb
```

The example's 15 cm curb is not reported (a curb height).

## How it works

The scene's triangles near the areas, people and signs are gathered in world space into a grid (1 m cells, with big
triangles in 32 m cells), and rays and slabs are tested against them directly. three.js's `Raycaster` would test every
triangle of a big merged mesh on every ray.

Left out of every check: hidden objects, objects not on layer 0, sprites, and meshes whose material is invisible,
shadow-only, colour-masked (`colorWrite: false`), additive, `BackSide` only, or transparent and nearly invisible
(opacity under 0.05 or `depthWrite: false`). The people's own meshes are also left out.

### Signs

Each sign has one or more faces: a `w` x `h` rectangle centered on the face's origin, facing its local +z. Each face is
its own plane, so a two-sided sign can be two planes back to back or two planes either side of a box.

| Issue | How it is found | Thresholds |
|-------|-----------------|------------|
| `sign-cut` | Another object is inside a slab `signSlab` either side of a face, within the face rectangle shrunk by `signSlab`. It reaches at least `minCut` in from the sign's edge and more than `signSlab` out on both sides (a post or wall through the sign). | `signSlab` 0.01 m, `minCut` 0.03 m |
| `sign-flush` | The same, but on one side only. The object lies in the sign's plane, so it can z-fight. | as above |
| `sign-blocked` | Rays go straight out `signClearance` from 14 x 5 points on each face. A face blocked at some points is reported with the share blocked. A face blocked at every point faces a wall or sits inside a sign box, which is fine unless every face is. | `signClearance` 0.5 m |

The default convention for finding signs is `object.userData.sign = { w, h }` on a group whose child meshes are the
faces. Pass `isSign(object) -> { w, h, faces? } | null` to use your own.

### People

Each person has a position (their feet), a radius, and optionally the mesh or group that draws them.

| Issue | How it is found | Thresholds |
|-------|-----------------|------------|
| `people-overlap` | Two people in the same `group` (or both with none) are closer than the sum of their radii. It is confirmed when one's vertices fall inside the other's convex outline (x, z). | `radius`, or `personRadius` 0.5 m |
| `person-in-structure` | Rays go out from the body's center at three heights (0.25-0.6, 0.6-1.2 and 1.2-1.9 m) in 12 directions. Each ray is as long as the body reaches that way (its own vertices in a 30° sector, or its radius with no mesh). A hit `personGap` or more short of that is reported. | `personGap` 0.03 m |
| `person-off-floor` | The floor straight below is more than `floorGap` from the feet, either sunk in or floating. | `floorGap` 0.03 m |

### Floors

In each area, vertical rays are cast on a grid every `step` metres. The grid is offset 13.7 mm so it misses the
models' round numbers. A surface is a hit whose normal has y > 0.7, within the area's y range.

A surface is **walkable** if it has `headroom` clear above it and can be reached from a seed by steps of `maxStep` or
less. Seeds are the area's `seeds`, the global `seeds` inside it, and the people standing in it. With none of those,
the flood fill starts from the topmost surface with headroom at the area's center.

A **step** is two neighbouring walkable, flat surfaces (normal y > 0.95) whose heights differ by `minStep` to
`maxStep`. The heights are measured on the two triangles' planes at the midpoint between the samples, so ramps and
canted floors are not steps. Neighbouring step edges of about the same height are joined into one issue (`floor-step`).

These are not reported:

- **Stair treads.** A step onto an `InstancedMesh`, when `instancedStairs` is on. This is a heuristic that fits
  scenes that draw treads as instances; turn it off if your stairs aren't instanced or your floors are. The same step
  repeated within `stairRepeat` also counts as a stair.
- **Decals and overlays.** A layer on one side lines up within `minStep` with the other side's surface.
- **Ledges** narrower than two samples.
- **Curbs.** A run of steps whose median height is within `curbTolerance` of one of `curbs`.

| Option | Default |
|--------|---------|
| `step` | 0.25 m |
| `minStep` | 0.01 m |
| `maxStep` | 0.30 m |
| `headroom` | 1.9 m |
| `curbs` | `[0.15]` |
| `curbTolerance` | 0.007 m |
| `instancedStairs` | `true` |
| `stairRepeat` | 0.6 m |
| `maxColumns` | 4,000,000 per area (a bigger area is skipped and listed in `stats.floorsSkipped`) |

`probe: [[x, z], ...]` lists the surfaces found at those points in `stats.probe`, for checking the check. Each
surface is printed as y, followed by `*` if walkable, `~` if sloped, or `^` if it has less than the headroom.

## API

```js
import * as THREE from "three";
import { lintScene } from "scene-linter";

const { issues, stats } = lintScene({
  THREE, scene,
  areas: [{ name: "plaza", min: [-20, null, -10], max: [10, null, 10], seeds: [[0, 0, 0]] }],  // null = unbounded
  people: [{ position: [1, 0, 2], radius: 0.3, object: personMesh, group: "plaza", name: "standing" }],
  peopleMeshes: [],     // merged crowd meshes: vertices go to the nearest person within 1.6 m; left out of other checks
  seeds: [],            // more points people stand on, for the floor flood fill
  isSign: (o) => o.userData.sign ? { w: o.userData.sign.w, h: o.userData.sign.h } : null,  // the default
  locate: (p) => ({ chainage: myLine.chainageAt(p) }),  // optional: your own coordinates, added to issue.at
  options: { only: ["signs", "people", "floors"], area: null, step: 0.25 /* ... */ },
});
```

Areas are axis-aligned world boxes. Each is `{ name, min, max, seeds? }` with `[x, y, z]` arrays or vectors, or a
`THREE.Box3` with a `name`. x and z must be finite for the floors check. Every option is listed with its default at the
top of `src/lint.js`.

Each issue looks like this:

```js
{ type: "floor-step", area: "plaza", at: { x, y, z, ...locate(p) }, amount: 0.05,
  what: "step of 5.0 cm ...", objects: ['upper: "slab B" MeshStandard #99aabb', ...],
  cam: { from: [x, y, z], to: [x, y, z] } }   // a viewpoint for a still of it
```

`lintScene` calls `scene.updateMatrixWorld(true)` first. Set the scene to the state you want checked (time of day,
animated parts, hidden vehicles) before calling it.

### Node

`lintScene` needs no WebGL, only `three` and the scene. Loaders that need a DOM, such as texture loaders, won't run in
Node, but geometry is all the checks use. See `test/lint.test.js`.

## CLI

```
scene-linter [dir | url] [--page index.html] [--hook __sceneLint] [--json] [--shots <dir>]
           [--only signs,people,floors] [--area <name>] [--step 0.25] [--min-step 0.01] [--max-step 0.3]
           [--min-cut 0.03] [--headroom 1.9] [--curbs 0.15,0.13] [--probe "x,z;x,z"] [--size 1280x720]
           [--timeout 300] [--config scene-lint.config.json] [--chrome <path>] [--chrome-args "<flags>"]
           [--wait-for-chrome]
```

- If you give a directory (default `.`), it is served on 127.0.0.1 and `--page` is opened from it. A URL is opened
  as is.
- Chrome comes from `--chrome`, then `CHROME`, then puppeteer's `channel: "chrome"` (the installed Google Chrome). It
  always gets `--ignore-gpu-blocklist`. On macOS it also gets `--use-angle=metal`. Add more flags with
  `--chrome-args` or `CHROME_ARGS`.
- `--json` prints `{ seconds, stats, issues }`. The readable report lists issues that are alike except for their
  numbers once, with where the others are.
- `--shots dir` saves a still of each issue as `<dir>/<n>-<type>.jpg`. This needs a `camera` function on the hook.
- `--wait-for-chrome` waits up to 20 minutes for any other headless Chrome to exit first, for machines that can only
  run one at a time.
- The exit code is 1 if it finds issues, 0 if the scene is clean, and 2 on an error.

Settings are read in this order, with later ones winning:

1. `scene-lint.config.json` in the working directory (or `--config`). Its keys match the flags, plus `target`,
   `waitForChrome`, and `options` for `lintScene`.
2. The hook's own `options`.
3. The flags.

```json
{ "target": "public", "page": "viewer.html", "options": { "curbs": [0.13, 0.15], "headroom": 2.1 } }
```

### The hook contract

The page sets a global (`window.__sceneLint`, or the name given with `--hook`). It can be the object below, a function
that returns it, or a promise of it.

```js
window.__sceneLint = {
  THREE, scene,                 // required
  areas, people, peopleMeshes, seeds, isSign, locate, options,   // optional, as for lintScene
  camera(from, to) { ... },     // optional, for --shots: aim at `to` from `from` ([x, y, z]), render, and return
                                // a data URL or a canvas (or nothing, and the page is screenshotted)
};
```

Set it once the scene is fully built and loaded. The CLI waits up to `--timeout` seconds for it. `lintScene` is sent
into the page as source text and run with `eval`, so a page with a strict Content-Security-Policy needs
`'unsafe-eval'` while it is being checked.

## Known false positives and limits

- **A slab laid on top of another floor reads as an overlay.** If its bottom face coincides with the floor, its edge
  is not reported. A raised slab that replaces the floor (two slabs side by side) is reported.
- **Curbs of other heights are reported.** A curb that isn't one of `curbs` (± `curbTolerance`) shows up as a step,
  for example a 13 cm curb over a roadway laid 2 cm up. Add its height to `curbs`.
- **Stairs drawn as ordinary meshes are usually skipped, but not always.** The `stairRepeat` rule catches most of
  them. Short stairs of one or two steps may be reported.
- **Ramps and canted floors are fine, but a sloped surface that meets a flat one is a judgement call.** It isn't
  compared, because only flat surfaces (normal y > 0.95) are.
- **A sign face that faces a wall is not reported,** as long as another face is clear. A one-sided sign against a
  wall reads as covered.
- **Hanger rods and brackets that meet a sign's edge** reach less than `minCut` in and are not reported. Raise
  `minCut` if yours reach further by design.
- **People are a cylinder of rays.** Arms and props outside the three height bands (0.25-1.9 m) are not tested
  against structures.
- **The floor grid samples every `step`.** Defects narrower than two samples are missed by design (see ledges above).

## Adapting an existing project

To adapt a scene whose positions are measured along a line (a railway, a road), make an area for each place to check,
and pass a `locate` that turns a world point back into the line's own coordinates. For example, for a rail film whose
scene exposes `at(d, lat, y)` (a world point at distance `d` along the line and `lat` to the side), `stations` and
`peopleSpots`, a page could set the hook like this:

```js
const box = (pts) => new THREE.Box3().setFromPoints(pts);
window.__sceneLint = {
  THREE, scene,
  // each station: the platform from 100 m before the stop to 30 m after, 25 m either side of the line
  areas: stations.map((S) => Object.assign(box([at(S.stop - 115, -25).p, at(S.stop - 115, 25).p,
    at(S.stop + 45, -25).p, at(S.stop + 45, 25).p]), { name: S.name })),
  people: peopleSpots.map((o) => ({ position: o.pos, radius: { standing: 0.3, bike: 0.9 }[o.kind] ?? 0.5,
    group: o.station, name: o.kind })),
  peopleMeshes: crowdMeshes,                          // the merged meshes the people are drawn with
  locate: (p) => { const { d, lat } = toLine(p); return { d, lat }; },
  options: { curbs: [0.13, 0.15] },                   // 15 cm curbs, and the same over a roadway laid 2 cm up
};
```

An axis-aligned box around a curved or diagonal stretch of line takes in more than the station. That is harmless but
slower; split long areas into several boxes if it matters.
