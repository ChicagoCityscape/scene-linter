# scene-linter

I kept finding the same three mistakes in a 3D model of a train station, and only after rendering a video: a post
hiding the last letter of a sign, two passengers standing inside each other, and a 10 cm lip where the station floor
met the sidewalk. So I wrote a script to find them first.

scene-linter checks a three.js scene for:

- **Signs** cut into or hidden by a structure (a post through the sign, a beam in front of it)
- **People** standing in each other, in a wall, or floating above the floor
- **Floors** with small steps where two surfaces should be level
- **The sky**: a sky dome left behind when the camera moves, which shows up as a pale band or seam across the sky
- **Tracks**: something solid in a train's way, or too close beside it
- **Surfaces**: a track's bed or a roadway that changes color all at once
- **Wires**: an overhead wire with a gap in it, or that stops in mid-air
- **Flicker**: two surfaces in the same spot, which trade places as the camera moves (z-fighting)

It only reads the scene's geometry, so it doesn't need to render anything. It runs in a browser page (through the
command line tool, with headless Chrome) or straight in Node.

License: [CC0 1.0](LICENSE). It's in the public domain; use it for anything.

## What it catches

These are real mistakes from the scene I wrote it for: a proposed train station at Chicago Ave and Halsted St in
[a cab-ride film](https://tunnel.stevevance.net/cabride/) about a regional rail tunnel in Chicago. I spotted each one
by eye in a rendered video, then fixed it.

The buildings and streets in these images come from [OpenStreetMap](https://www.openstreetmap.org/copyright),
© OpenStreetMap contributors.

| | Before | After |
|---|---|---|
| **A post hides the sign's last letter.** The sign hung 7 cm past its post. Now it's centered between its posts. | ![The sign reads "Chicago/Halstec": a post hides the final d](docs/images/sign-before.jpg) | ![The same sign, centered between its posts, reads "Chicago/Halsted"](docs/images/sign-after.jpg) |
| **A step where there shouldn't be one.** The station floor tilted with the track (1.4°), so it ended up 10 cm above the sidewalk at one end and 12 cm below it at the other. Now it's level. | ![A visible lip and sloping edge where the paved floor meets the sidewalk](docs/images/floor-step-before.jpg) | ![The paved floor meets the sidewalk flush, with no edge](docs/images/floor-step-after.jpg) |
| **Two passengers in the same spot.** At the foot of the stairs, the man in blue and the woman behind him were placed inside each other. Now they stand far enough apart that they don't overlap. | ![A man in blue and a woman with a green suitcase merged into one figure on the platform](docs/images/people-before.jpg) | ![The man in blue, now standing clear of the others, beside a bicycle](docs/images/people-after.jpg) |

## Quick start

```sh
npm install
npm test                 # runs lintScene in Node on examples/scene.js
CHROME="/path/to/chrome" npm run example   # the CLI on examples/index.html
```

`npm run example` prints:

```
scene-lint: 4 issue(s) in 1 s  (triangles 54, ..., curbsSkipped 1, ...)

1. SIGN-CUT  plaza  —  2 x 0.5 m sign is cut through by another object (it reaches 5 cm behind and 5 cm in front), 25 cm in from the sign's edge
   at world -5.05, 2.26, 4.99
   - "post" MeshStandard #333333
2. PEOPLE-OVERLAP  plaza  —  person 1 and person 2 0.30 m apart (their radii add to 0.60 m); 40 vertices of one inside the other's outline
   ...
3. FLOOR-STEP  plaza  —  step of 5.0 cm (5.0-5.0) between walking surfaces, along 18.25 m (73 samples), x -0.11 to -0.11, z -8.99 to 9.01
   - upper: "slab B" MeshStandard #99aabb
   - lower: "slab A" MeshStandard #bbbbbb
4. FLICKER  plaza  —  two objects overlap in the same plane (within 5 mm) over 4.00 m²: they flicker (z-fighting)
```

The example scene also has a red rug laid 1 mm above the floor, which flickers, and a 15 cm curb, which isn't reported
(curbs are supposed to be steps).

## How it works

It gathers the scene's triangles into a grid and shoots rays at them. (three.js's own `Raycaster` is too slow for
this, because it tests every triangle of a big merged mesh on every ray.) Hidden and invisible objects are skipped.

### Signs

A sign is a rectangle that faces its local +z. The script reports three problems:

| Issue | What it means | Thresholds |
|-------|---------------|------------|
| `sign-cut` | Something passes through the sign, at least `minCut` in from its edge. | `minCut` 0.03 m |
| `sign-flush` | Something lies in the sign's plane on one side, so the two can flicker (z-fighting). | `signSlab` 0.01 m |
| `sign-blocked` | Something stands within `signClearance` in front of part of the sign. | `signClearance` 0.5 m |

By default, a sign is a group with `object.userData.sign = { w, h }`, and its child meshes are the faces. Pass
`isSign(object) -> { w, h, faces? } | null` if your scene marks signs differently.

### People

Each person is a position (their feet) and a radius, plus the mesh that draws them if you have it.

| Issue | What it means | Thresholds |
|-------|---------------|------------|
| `people-overlap` | Two people are closer than their radii added together. | `radius`, or `personRadius` 0.5 m |
| `person-in-structure` | Part of a person is inside a wall, post or bench. | `personGap` 0.03 m |
| `person-off-floor` | The floor is more than `floorGap` above or below their feet. | `floorGap` 0.03 m |

### Floors

In each area, the script samples the floor on a grid every 25 cm. It looks for places people can walk to and flags
any step between 1 and 30 cm. Ramps and tilted floors aren't steps.

It skips stair treads (anything drawn with an `InstancedMesh`, or the same step repeated), decals laid on a floor,
narrow ledges, and curbs.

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

### Flicker

When two surfaces sit in the same plane (or within a few millimeters of it) and overlap, the graphics card can't tell
which one is in front, so they trade places from frame to frame. The script looks for overlapping, parallel triangles
from two different objects within `flickerGap` of each other.

It skips pairs nobody could see fight: two one-sided faces that never face the same way, two solid objects pressed
together, something standing on a floor (its foot faces down), two surfaces of the same plain color, and anything drawn
with the usual cures (a polygon offset, no depth test, or a stencil).

On a big scene that still leaves a lot of small contacts, like beam ends against a ceiling. To keep only the flicker
you'd actually see, add `--confirm-flicker`. For each pair, the tool takes pictures from 3, 15 and 60 m away (flicker
gets worse with distance), each with one object, the other, both and neither, and checks whether the real picture shows
a mix of the two surfaces where they overlap. A stable pair shows one surface; a flickering pair shows stripes or
specks of both. It needs your page's `camera(from, to)` to return the canvas it drew on. It takes a few seconds per
pair.

| Option | Default |
|--------|---------|
| `confirmFlicker` (`--confirm-flicker`) | `false` |
| `confirmMix` | 0.05 (5% of the overlap showing the wrong surface) |
| `confirmDistances` | `[3, 15, 60]` m |

| Option | Default |
|--------|---------|
| `flickerGap` | 0.005 m |
| `flickerMinArea` | 0.0025 m² |

### Tracks

Give each track in `paths` as a line of points along its middle, at rail height:

```js
paths: [{ name: "track 1", points: [[0, 0, 0], [0, 0, 100]], gauge: "aar-c", lowWidth: 2.9 }]
```

| Issue | What it means |
|---|---|
| `track-blocked` | Something solid is inside the train's outline, the loading gauge. |
| `track-too-close` | Something solid is outside the outline but within `clearance` of the track's middle. |

- `gauge`: `aar-c` (the default: 3.25 m wide, 4.72 m high), `aar-f` (5.18 m high), `aar-h` (6.17 m high), or your own
  `{ width, height }`. Each is checked as a plain box, though the real AAR plates narrow at the top and bottom.
- `clearance`: 2.44 m (8 ft). Set 0 in a tunnel, to check only the outline.
- `clearanceAbove`: 1.3 m. Lower things, like platforms, may stand inside the clearance. `lowWidth` narrows the
  outline up to that height, for platforms built to a narrower train.
- `bottom`: 0.25 m above the rail, so ties and crossings aren't reported.
- Banked track: give each point a fourth number, the lean in radians (plus when the right-hand rail is higher), and the
  outline leans with it.
- `ignore(object)`: leave out what belongs there, like the trains.

These are starting points for spotting modeling mistakes, not an engineering clearance check. Rules differ by place, and
the extra room trains need on curves isn't added. The same check works for any way that has to stay open, like a road.

### Surfaces

When a scene is put together from separate models, each brings its own idea of what gravel or asphalt looks like, and a
hard line shows where they meet. This check follows the middle of each track in `paths` and each road in `roads`, and
compares the 10 m before each point with the 10 m after it:

```js
roads: [{ name: "63rd St", points: [[-100, 0, 0], [100, 0, 0]], width: 12 }]   // along the middle, at the pavement's height
```

| Issue | What it means |
|---|---|
| `track-color` | The bed under a track changes color all at once. |
| `road-color` | A roadway does. Roads that meet end to end are followed as one. |

It looks straight down and uses each surface's own color: the material, its texture, and vertex and instance colors.
Colors that a custom shader works out, and the lighting, aren't seen; set `material.userData.lintColor` to give a
material's real color. A change that goes back to the first color soon after, like a grade crossing, isn't reported, and neither is a road that
turns green (grass, where the road isn't drawn).

Two beds can average the same color from above and still look nothing alike, like ties painted on a flat strip beside
real ones. So if your page's `camera(from, to)` returns its canvas, the tool also takes pictures from a low angle
wherever a track bed's materials change, and compares those. Shadows and passing trains can fool the pictures, so hide the
trains first. A path with `only: "surfaces"` is left out of the Tracks check.

| Option | Default |
|--------|---------|
| `surfaceDiff` (`--surface-diff`) | 12 (CIE Lab distance; about 2 is the least you'd notice side by side) |
| `surfaceWindow` | 10 m |
| `surfacePatch` (`--surface-patch`) | 35 m: the longest crossing to ignore |

### Wires

A wire over a railroad is often drawn in many short pieces, and it's easy to lose some of them. This check follows every
wire and reports the places where it isn't joined to anything:

```js
wires: [{ name: "track 1 contact wire", points: [[0, 6, 0], [0, 6, 50], [0, 6, 100]] }],   // or segments: [[a, b], ...]
wireEnds: [[0, 6, 0], (p) => p.z > 99],   // where a wire is meant to stop: a point (within 3 m, or a 4th number), or a function
```

Any `THREE.Line` or `THREE.LineSegments` with `object.userData.wire = true` (or a name) is checked too.

| Issue | What it means |
|---|---|
| `wire-gap` | A wire stops, and starts again farther on, roughly in line. |
| `wire-end` | A wire ends in mid-air, with nothing solid there to hold it. |

It doesn't check whether a wire that isn't drawn at all is missing.

| Option | Default |
|--------|---------|
| `wireJoin` | 0.25 m: ends this close are joined |
| `wireGap` | 150 m: the longest gap to look across |
| `wireAnchor` | 0.3 m: an end this close to something solid is fixed to it |

### The sky

Many scenes draw the sky as a big sphere that's supposed to follow the camera. If some code path forgets to move it,
the camera ends up near the sphere's edge, or outside it, and you see a streak across the sky. (Mine did exactly that:
the camera I used for stills never moved the sphere, so it sat 14 km from the middle of a 7 km sky.)

The script finds every large inside-out mesh (`side: THREE.BackSide`, at least `domeMin` across) and reports any camera
in the scene, or any point in `viewpoints`, that's more than a quarter of the dome's radius from its middle.

| Option | Default |
|--------|---------|
| `domeMin` | 500 m |
| `domeOffCenter` | 0.25 |
| `viewpoints` | `[]` |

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

Areas are boxes in world coordinates (`{ name, min, max }`, or a named `THREE.Box3`). Every option and its default is
at the top of `src/lint.js`.

A model can also declare its own area, so you don't have to pass it in. Set `userData.lintArea` on any object in the
scene, in that object's own frame:

```js
station.userData.lintArea = { name: "Division/Orleans", min: [-45, -1, -150], max: [40, 20, 14],
  seeds: [[-1.5, 0.15, -9.5]], people: [{ position: [-6.5, 0.15, -8.0], radius: 0.3, kind: "standing" }] };
```

It's checked like an area you passed in, wherever the model is placed (moved or scaled, not turned). Its people join
`people`, grouped under the area's name, and its issues' `at` also gives `local`: the point in the model's own frame,
which is easier to find in the model's code than a world position.

Each issue looks like this:

```js
{ type: "floor-step", area: "plaza", at: { x, y, z, ...locate(p) }, amount: 0.05,
  what: "step of 5.0 cm ...", objects: ['upper: "slab B" MeshStandard #99aabb', ...],
  cam: { from: [x, y, z], to: [x, y, z] } }   // a viewpoint for a still of it
```

Set the scene up the way you want it checked (time of day, moving parts, hidden vehicles) before you call `lintScene`.

### Node

It doesn't need WebGL, only `three` and your scene, so it runs in Node too. See `test/lint.test.js`.

## Command line

The command line tool checks a scene that your web page builds. Using it takes two steps.

**1. Hand your scene to the tool.** Add this line to your page, right after your code finishes building the scene:

```js
window.__sceneLint = { THREE, scene };
```

`THREE` is the three.js module your page already imports, and `scene` is your `THREE.Scene`. (The tool waits for this
line, so it doesn't check a half-built scene.)

**2. Run the tool on the folder your page is in** (or on its URL), from this repo:

```sh
node bin/scene-lint.mjs ./my-site --page index.html
```

It opens the page in headless Chrome, checks the scene, and prints a report like the one in the quick start.

### All the options

```
scene-linter [dir | url] [--page index.html] [--hook __sceneLint] [--json] [--shots <dir>]
           [--only signs,people,floors] [--area <name>] [--step 0.25] [--min-step 0.01] [--max-step 0.3]
           [--min-cut 0.03] [--headroom 1.9] [--curbs 0.15,0.13] [--probe "x,z;x,z"] [--size 1280x720]
           [--timeout 300] [--config scene-lint.config.json] [--chrome <path>] [--chrome-args "<flags>"]
           [--wait-for-chrome]
```

Point it at a folder (it serves it locally) or a URL. It opens the page in headless Chrome, waits for your scene, and
prints a report. A few flags worth knowing:

- `--json` prints the issues as JSON.
- `--shots dir` saves a picture of each issue (your page needs a `camera` function for this).
- `--wait-for-chrome` waits while another headless Chrome is busy, for computers without much memory. An idle one is ignored.

It exits with 1 when it finds something, 0 when the scene is clean, and 2 on an error.

Settings can also go in `scene-lint.config.json`:

```json
{ "target": "public", "page": "viewer.html", "options": { "curbs": [0.13, 0.15], "headroom": 2.1 } }
```


### Telling the tool more about your scene

Step 1 is enough to check every sign. To check floors, tell the tool which `areas` to look at (boxes around your
platforms, plazas and so on). To check people, list them in `people`. To save a picture of each problem (`--shots`),
give it a `camera` function. They all go in the same object, and they're the same settings as `lintScene` in the API
section:

```js
window.__sceneLint = {
  THREE, scene,                 // required
  areas, people, peopleMeshes, seeds, isSign, locate, options,   // optional, as for lintScene
  camera(from, to) { ... },     // optional, for --shots: aim at `to` from `from` ([x, y, z]), render, and return
                                // a data URL or a canvas (or nothing, and the page is screenshotted)
};
```

(If your page has a strict Content-Security-Policy, it needs `'unsafe-eval'` while it's being checked.)

## What it gets wrong

It's not perfect. Things to watch for:

- **Curbs of other heights get reported.** Add their heights to `curbs`.
- **Short stairs** of one or two steps may be reported if they aren't drawn as instances.
- **A slab laid on top of a floor** looks like a decal, so its edge isn't reported.
- **People are checked as a cylinder**, so an arm or a bag sticking out isn't tested.
- **Anything smaller than the floor grid** (25 cm) can slip through.

## Using it with a scene laid out along a line

My scene is a rail line, so everything in it is placed by distance along the track. If yours is too, make one area per
place to check, and give `locate` a function that turns a world point back into your own coordinates:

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

If you build something with it, or find a mistake it should catch, I'd like to hear about it. Open an issue.
