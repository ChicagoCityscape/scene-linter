// Runs lintScene in Node (no WebGL) on examples/scene.js and checks it finds exactly the planted defects.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { lintScene } from "../src/lint.js";
import { buildScene } from "../examples/scene.js";

test("finds each planted defect, and only those", () => {
  const { issues, stats } = lintScene({ THREE, ...buildScene(THREE) });
  assert.deepEqual(issues.map((is) => is.type).sort(), ["floor-step", "people-overlap", "sign-cut"]);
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
