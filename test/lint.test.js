// Runs lintScene in Node (no WebGL) on examples/scene.js and checks it finds exactly the planted defects.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { lintScene } from "../src/lint.js";
import { buildScene } from "../examples/scene.js";

test("finds each planted defect, and only those", () => {
  const { issues, stats } = lintScene({ THREE, ...buildScene(THREE) });
  assert.deepEqual(issues.map((is) => is.type).sort(), ["flicker", "floor-step", "people-overlap", "sign-cut"]);
  const step = issues.find((is) => is.type === "floor-step");
  assert.ok(Math.abs(step.amount - 0.05) < 0.002, `step ${step.amount}`);
  assert.ok(Math.abs(step.at.x) < 0.2, `step at x ${step.at.x}`);
  assert.equal(step.area, "plaza");
  const cut = issues.find((is) => is.type === "sign-cut");
  assert.match(cut.objects[0], /"post"/);
  assert.match(issues.find((is) => is.type === "people-overlap").what, /vertices of one inside the other's outline/);
  assert.equal(stats.curbsSkipped, 1, "the 15 cm curb is skipped");
  assert.equal(stats.signs, 1);
  assert.equal(stats.people, 2);
});

test("the same scene without the defects is clean", () => {
  const { issues, stats } = lintScene({ THREE, ...buildScene(THREE, { clean: true }) });
  assert.deepEqual(issues, []);
  assert.equal(stats.curbsSkipped, 1);
});

test("the curb is reported when 15 cm is not a curb height", () => {
  const { issues } = lintScene({ THREE, ...buildScene(THREE, { clean: true }), options: { curbs: [] } });
  assert.deepEqual(issues.map((is) => [is.type, is.amount]), [["floor-step", 0.15]]);
});

test("locate() adds the project's own coordinates; isSign() and `only` are honoured", () => {
  const built = buildScene(THREE);
  const { issues, stats } = lintScene({ THREE, ...built, locate: (p) => ({ chainage: p.x + 100 }),
    isSign: (o) => (o.name === "sign" ? { w: 2, h: 0.5, faces: o.children } : null), options: { only: "signs" } });
  assert.deepEqual(issues.map((is) => is.type), ["sign-cut"]);
  assert.ok(Math.abs(issues[0].at.chainage - 95) < 1.1);
  assert.equal(stats.people, undefined);
});

test("people without meshes use their radius; one sunk in the floor and one in a wall are found", () => {
  const { scene } = buildScene(THREE, { clean: true });
  const wall = new THREE.Mesh(new THREE.BoxGeometry(0.2, 2.5, 4), new THREE.MeshStandardMaterial());
  wall.name = "wall"; wall.position.set(-7, 1.25, 0); scene.add(wall);
  const { issues } = lintScene({ THREE, scene, people: [
    { position: [-7.3, 0, 0], radius: 0.3, name: "by the wall" },
    { position: [-2, -0.1, 3], radius: 0.3, name: "sunk" },
  ], options: { only: ["people"] } });
  assert.deepEqual(issues.map((is) => `${is.type} ${is.what.split(" (")[0]}`).sort(), ["person-in-structure by the wall", "person-off-floor sunk"]);
});

test("a camera far from the middle of a sky dome is reported; one in the middle is not", () => {
  const { scene, ...rest } = buildScene(THREE, { clean: true });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(7000, 24, 12), new THREE.MeshBasicMaterial({ side: THREE.BackSide }));
  dome.name = "sky"; scene.add(dome);
  const cam = new THREE.PerspectiveCamera(); scene.add(cam);
  cam.position.set(100, 10, -50);
  assert.deepEqual(lintScene({ THREE, scene, ...rest }).issues, []);
  cam.position.set(9000, 10, 9000);                                // the dome left behind: the camera is outside it
  const { issues } = lintScene({ THREE, scene, ...rest });
  assert.deepEqual(issues.map((is) => is.type), ["sky-off-center"]);
  assert.match(issues[0].what, /outside it/);
});

test("two overlapping surfaces in the same plane flicker; one 2 cm above the other does not; same-color ones are skipped", () => {
  const { scene, ...rest } = buildScene(THREE, { clean: true });
  const tile = (name, y, x) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: / B$/.test(name) ? 0x224488 : 0x884422 })); m.name = name; m.position.set(x, y, 3); scene.add(m); };
  tile("mat A", 0.5, -4); tile("mat B", 0.501, -3.6);             // 1 mm apart, overlapping by 0.6 x 1 m
  tile("rug A", 0.5, 4); tile("rug B", 0.52, 4.4);                // 2 cm apart: a deliberate layer
  const { issues } = lintScene({ THREE, scene, ...rest, options: { only: ["flicker"] } });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].type, "flicker");
  assert.ok(Math.abs(issues[0].amount - 0.6) < 0.01, `overlap ${issues[0].amount}`);
  assert.ok(issues[0].objects.some((o) => /"mat A"/.test(o)) && issues[0].objects.some((o) => /"mat B"/.test(o)));
  const same = (name, x) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x777777 })); m.name = name; m.position.set(x, 0.6, -3); scene.add(m); };
  same("grey A", 0); same("grey B", 0.4);                         // the same plain colour: nobody could see them fight
  assert.equal(lintScene({ THREE, scene, ...rest, options: { only: ["flicker"] } }).issues.length, 1);
});

test("an area a model declares on itself (userData.lintArea) is checked, with points in the model's own frame", () => {
  const { scene, areas, people, seeds } = buildScene(THREE);
  const model = new THREE.Group(); model.position.set(50, 0, 20);
  for (const o of [...scene.children]) model.add(o);
  scene.add(model);
  model.userData.lintArea = { name: "plaza", min: areas[0].min, max: areas[0].max, seeds };
  const moved = people.map((P) => ({ ...P, position: P.position.clone().add(model.position) }));
  const { issues } = lintScene({ THREE, scene, people: moved });
  assert.deepEqual(issues.map((is) => is.type).sort(), ["flicker", "floor-step", "people-overlap", "sign-cut"]);
  const step = issues.find((is) => is.type === "floor-step");
  assert.equal(step.area, "plaza");
  assert.ok(Math.abs(step.at.x - 50) < 0.2 && Math.abs(step.at.local[0]) < 0.2, `step at x ${step.at.x}, local ${step.at.local}`);
});

test("small surfaces against a big one: found wherever they are on it, also just outside the checked area", () => {
  const scene = new THREE.Scene();
  const flat = (name, w, d, x, y, z, color) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color })); m.name = name; m.position.set(x, y, z); scene.add(m); };
  flat("ground", 300, 300, 0, 0, 0, 0x778877);
  flat("near", 1, 1, 40.3, 0.001, -17.7, 0xaa3333);               // 1 mm above the ground: flickers
  flat("edge", 12, 1, 100, 0.001, 0, 0x3333aa);                   // reaches from the area's last 32 m cell into the next
  flat("clear", 1, 1, -40, 0.05, 25, 0x33aa33);                   // 5 cm above: fine
  const { issues, stats } = lintScene({ THREE, scene, areas: [{ name: "field", min: [-60, -1, -60], max: [90, 3, 60] }], options: { only: ["flicker"] } });
  const found = Object.fromEntries(issues.map((is) => [is.objects.join().match(/"(near|edge|clear)"/)?.[1], is.amount]));
  assert.deepEqual(Object.keys(found).sort(), ["edge", "near"]);
  assert.ok(Math.abs(found.near - 1) < 0.01 && Math.abs(found.edge - 12) < 0.05, JSON.stringify(found));
  assert.ok(stats.flickerSeconds >= 0 && stats.checkSeconds >= stats.gatherSeconds);
});

test("tracks: a building on the track, and a post too close beside it; a platform, a bridge and a post 2.5 m off are fine", () => {
  const scene = new THREE.Scene();
  const box = (name, w, h, d, x, y, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ color: 0x884422 })); m.name = name; m.position.set(x, y, z); scene.add(m); return m; };
  box("ground", 200, 0.2, 200, 0, -0.3, 0);
  box("hut", 6, 4, 8, 2, 2, 10);                                  // its walls cross the track (along z, x = 0)
  box("post near", 0.2, 6, 0.2, 2.1, 3, -20);                     // 2 m from the middle: outside the train, inside the clearance
  box("post clear", 0.2, 6, 0.2, -2.6, 3, -20);
  box("platform", 3, 1.2, 40, -3.2, 0.6, -50);                    // its edge 1.7 m from the middle, 1.2 m high
  box("bridge", 40, 1, 6, 0, 6, 40);
  const paths = [{ name: "track 1", points: [[0, 0, -90], [0, 0, 0], [0, 0, 90]] }];
  const { issues, stats } = lintScene({ THREE, scene, paths });
  assert.deepEqual(issues.map((is) => is.type).sort(), ["track-blocked", "track-too-close"]);
  const hut = issues.find((is) => is.type === "track-blocked"), post = issues.find((is) => is.type === "track-too-close");
  assert.match(hut.objects.join(), /hut/); assert.ok(Math.abs(hut.at.z - 6) < 0.1 || Math.abs(hut.at.z - 14) < 0.1 || Math.abs(hut.at.z - 10) < 4.1);
  assert.match(post.objects.join(), /post near/); assert.ok(Math.abs(post.amount - 2) < 0.01, `${post.amount}`);
  assert.equal(stats.paths, 1);
  // a taller gauge meets the bridge; a sloped track is followed up and over the ground
  assert.ok(lintScene({ THREE, scene, paths: [{ ...paths[0], gauge: "aar-h" }] }).issues.some((is) => /bridge/.test(is.objects.join())));
  assert.deepEqual(lintScene({ THREE, scene, paths: [{ name: "ramp", points: [[60, 0, -90], [60, 9, 90]] }] }).issues, []);
});

test("tracks: a canted track's outline leans with it, by the fourth number of each point", () => {
  const scene = new THREE.Scene();
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.2, 3, 0.2), new THREE.MeshStandardMaterial()); m.name = "post"; m.position.set(1.95, 4.5, 0); scene.add(m);
  const run = (lean) => lintScene({ THREE, scene, paths: [{ name: "curve", points: [[0, 0, -20, lean], [0, 0, 20, lean]] }] }).issues.map((is) => is.type);
  assert.deepEqual(run(0), ["track-too-close"]);                 // the post is on the left of a track running along +z
  assert.deepEqual(run(0.1), ["track-blocked"]);                 // the right rail up: the train's top leans left, into the post
  assert.deepEqual(run(-0.3), []);                               // the left rail up: it leans well away
});

test("surfaces: a track bed or a road that changes color all at once is reported; a crossing, a gradual change and lane lines are not", () => {
  const scene = new THREE.Scene();
  const slab = (name, x, w, z0, z1, color, y = 0) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, z1 - z0).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color })); m.name = name; m.position.set(x, y, (z0 + z1) / 2); scene.add(m); return m; };
  const line = (x) => [[x, 0, -100], [x, 0, 100]];
  slab("gravel", 0, 6, -100, 0, 0x6b6257); slab("slab", 0, 6, 0, 100, 0xb8b2a8);                                    // reported
  slab("gravel", 20, 6, -100, 100, 0x6b6257); slab("crossing", 20, 6, -8, 8, 0xb8b2a8, 0.05);                        // a grade crossing
  for (let i = 0; i < 40; i++) slab("fade", 40, 6, -100 + i * 5, -95 + i * 5, new THREE.Color(0x6b6257).lerp(new THREE.Color(0x968e83), i / 39));
  slab("street", 60, 10, -100, 100, 0x77777a); for (let i = 0; i < 20; i++) slab("lane line", 60, 0.3, i * 5, i * 5 + 4, 0xffffff, 0.01);
  slab("old street", 80, 10, -100, 0, 0x55555a); slab("new street", 80, 10, 0, 100, 0x99999c);                       // reported, where two roads join
  const run = (o = {}) => lintScene({ THREE, scene, options: { only: ["surfaces"], ...o }, paths: [0, 20, 40].map((x) => ({ name: "track " + x, points: line(x) })),
    roads: [{ name: "striped", width: 10, points: line(60) }, { name: "west", width: 10, points: [[80, 0, -100], [80, 0, 0]] }, { name: "east", width: 10, points: [[80, 0, 100], [80, 0, 0]] }] }).issues;
  const is = run(); assert.deepEqual(is.map((q) => q.type).sort(), ["road-color", "track-color"], JSON.stringify(is, null, 1));
  const t = is.find((q) => q.type === "track-color"); assert.ok(Math.abs(t.at.x) < 0.1 && Math.abs(t.at.z) < 2, JSON.stringify(t.at)); assert.match(t.objects.join(), /before: "gravel".*after: "slab"/);
  assert.ok(Math.abs(is.find((q) => q.type === "road-color").at.z) < 2);
  assert.deepEqual(run({ surfaceDiff: 60 }), []);
  assert.ok(run({ surfacePatch: 5 }).some((q) => /track 20/.test(q.what)));                                         // (the crossing, when it doesn't count as one)
});

test("surfaces: with render(), a bed painted flat beside one of real ties is found by its look, though both average the same from above", () => {
  const scene = new THREE.Scene();
  for (const [name, z] of [["painted", -50], ["real", 50]]) { const m = new THREE.Mesh(new THREE.PlaneGeometry(6, 100).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x8f887c })); m.name = name; m.position.z = z; scene.add(m); }
  // stands in for a renderer: pale up to z = 0, dark past it
  const render = (from, to) => ({ width: 32, height: 18, data: Uint8ClampedArray.from({ length: 32 * 18 * 4 }, (_, i) => (i % 4 === 3 ? 255 : to[2] < 0 ? 170 : 90)) });
  const run = (extra) => lintScene({ THREE, scene, options: { only: ["surfaces"] }, paths: [{ name: "track 1", points: [[0, 0, -100], [0, 0, 100]] }], ...extra }).issues;
  assert.deepEqual(run({}), []);
  const is = run({ render }); assert.equal(is.length, 1, JSON.stringify(is)); assert.match(is[0].what, /in pictures/); assert.ok(Math.abs(is[0].at.z) < 2);
});

test("wires: a gap, and an end in mid-air, are reported; joined pieces, an end on a pole, and one given as right are not", () => {
  const scene = new THREE.Scene(), pole = new THREE.Mesh(new THREE.BoxGeometry(0.3, 8, 0.3), new THREE.MeshStandardMaterial()); pole.position.set(0, 4, 100.1); scene.add(pole);
  const line = (x, ...cuts) => cuts.map(([a, b]) => ({ name: "wire " + x, segments: Array.from({ length: Math.ceil((b - a) / 10) }, (_, i) => [[x, 6, a + i * 10], [x, 6, Math.min(a + (i + 1) * 10, b)]]) }));
  const run = (wires, extra = {}) => lintScene({ THREE, scene, wires, options: { only: ["wires"] }, wireEnds: [(p) => p.z < -99 || (p.x > 5 && p.z > 99)], ...extra }).issues;
  assert.deepEqual(run(line(0, [-100, 100])), []);                                  // to the pole
  assert.deepEqual(run(line(10, [-100, 100])), []);                                 // to an end that's meant to be there
  const gap = run(line(10, [-100, -40], [45, 100]));
  assert.equal(gap.length, 1, JSON.stringify(gap)); assert.equal(gap[0].type, "wire-gap"); assert.ok(Math.abs(gap[0].amount - 85) < 0.1); assert.ok(Math.abs(gap[0].at.z - 2.5) < 0.1);
  // a siding's wire that stops 2 m short of the one it should join, and one that reaches it
  const siding = (x) => [...line(10, [-100, 100]), { name: "siding", points: [[30, 6, -100], [x, 6, 0]] }];
  assert.deepEqual(run(siding(12)).map((q) => [q.type, q.objects[0]]), [["wire-end", "siding"]]);
  assert.deepEqual(run(siding(10)), []);
  // two wires, one above the other, with the same gap: one issue; a doubled piece doesn't hide it
  const two = [6, 7.2].flatMap((y) => [[-100, -20], [20, 100]].map(([a, b]) => ({ name: "y" + y, points: [[10, y, a], [10, y, b]] })));
  assert.match(run([...two, two[0]])[0].what, /^2 wires stop and start again 40.00 m/); assert.equal(run([...two, two[0]]).length, 1);
  // a Line in the scene, marked as a wire
  const l = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([[40, 6, -100], [40, 6, 0]].map((p) => new THREE.Vector3(...p))), new THREE.LineBasicMaterial()); l.userData.wire = "catenary"; scene.add(l);
  assert.deepEqual(run([]).map((q) => [q.type, q.objects[0]]), [["wire-end", "catenary"]]);
});
