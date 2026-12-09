/*
 * A tiny scene with one of each defect, for the tests and the CLI demo (examples/index.html):
 *   - a sign cut through by its post
 *   - two people standing in each other
 *   - a 5 cm step where two floor slabs meet
 *   - a red rug laid 1 mm above the floor, which flickers (clean: 2 cm above, which doesn't)
 * and one thing that is NOT a defect:
 *   - a 15 cm curb down to a roadway (a default curb height, so it is skipped)
 *
 * buildScene(THREE, { clean: true }) builds the same scene without the defects (for checking for false positives).
 *
 *   x: -20 ... -10 roadway (top -0.15) | -10 ... 0 slab A (top 0) | 0 ... 10 slab B (top 0.05, or 0 when clean)
 */
export function buildScene(THREE, { clean = false } = {}) {
  const scene = new THREE.Scene();
  const mat = (color) => new THREE.MeshStandardMaterial({ color });
  const slab = (name, x0, x1, top, thick, color) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, thick, 20), mat(color));
    m.name = name; m.position.set((x0 + x1) / 2, top - thick / 2, 0); scene.add(m); return m;
  };
  slab("roadway", -20, -10, -0.15, 0.2, 0x555555);
  slab("slab A", -10, 0, 0, 0.2, 0xbbbbbb);
  slab("slab B", 0, 10, clean ? 0 : 0.05, 0.3, 0x99aabb);

  // a two-sided sign (userData.sign = { w, h }; two planes back to back, each facing its local +z) on a post
  const sign = new THREE.Group();
  sign.name = "sign"; sign.userData.sign = { w: 2, h: 0.5 };
  const tex = mat(0x2255aa);
  const front = new THREE.Mesh(new THREE.PlaneGeometry(2, 0.5), tex), back = new THREE.Mesh(new THREE.PlaneGeometry(2, 0.5), tex);
  back.rotation.y = Math.PI;
  sign.add(front, back);
  sign.position.set(-5, 2.5, 5);
  scene.add(sign);
  const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, 3, 0.1), mat(0x333333));
  post.name = "post";
  post.position.set(-5, 1.5, clean ? 5.1 : 5);      // clean: the post stands behind the sign (touching nothing)
  scene.add(post);

  // two people (simple cylinders), feet on slab A
  const person = (x, z) => {
    const g = new THREE.Group(), body = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 1.7, 16), mat(0xcc8866));
    body.position.y = 0.85; g.add(body); g.position.set(x, 0, z); scene.add(g); return g;
  };
  const p1 = person(-5, -5), p2 = person(clean ? -3 : -4.7, -5);
  const people = [
    { position: p1.position.clone(), radius: 0.3, object: p1, name: "person 1" },
    { position: p2.position.clone(), radius: 0.3, object: p2, name: "person 2" },
  ];

  // a red rug on slab A, 1 mm above it (flickers), or 2 cm (clean: a deliberate layer)
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), mat(0xaa2222));
  rug.name = "rug"; rug.position.set(-7, clean ? 0.02 : 0.001, 3); scene.add(rug);

  // the area to check for floor steps (y unbounded), and a point people can stand on
  const areas = [{ name: "plaza", min: [-19, null, -9], max: [9, null, 9] }];
  const seeds = [[-5, 0, 0]];
  scene.updateMatrixWorld(true);
  return { scene, areas, people, seeds };
}
