/*
 * scene-linter: check a three.js scene for defects that are easy to miss until they show up in a render: sign text
 * cut into or hidden by a structure, people standing in each other, in a structure or off the floor, and small
 * unintended steps where two walking surfaces meet.
 *
 *   import { lintScene } from "scene-linter";
 *   const { issues, stats } = lintScene({ THREE, scene, areas, people, isSign, locate, options });
 *
 * It uses only the scene's geometry and world matrices (no renderer, no DOM), so it runs in a browser page or in Node.
 * It is also self-contained (no imports, no module-level helpers): the CLI sends its source into the page as text.
 *
 * Rays are cast against the scene's own triangles, gathered in world space into a grid near the areas, the people and
 * the signs (three.js's Raycaster would test every triangle of a big merged mesh on every ray). Triangles of hidden
 * objects, of shadow-only, color-masked, additive, back-side-only or near-invisible materials, and of the people
 * themselves are left out.
 *
 * Inputs (all world space, metres, y up):
 *   areas   [{ name, min: [x,y,z], max: [x,y,z], seeds? }] (or a THREE.Box3 with a name) where floors are checked; y
 *           bounds (null = unbounded) keep only the walking surfaces in that height range
 *   people  [{ position, radius?, object?, group?, name? }]: position is the feet; object (a mesh or group) is the
 *           body, left out of every other check; only people of the same group are compared for overlap
 *   peopleMeshes  merged crowd meshes: their vertices go to the nearest person (within 1.6 m) and they are left out
 *   paths   [{ name, points: [[x,y,z], ...], gauge?, clearance?, bottom?, clearanceAbove?, ignore?(object) }]: tracks (or other
 *           ways that must stay open), along the middle, at rail height. gauge: "aar-c" (default: 3.25 m wide, 4.72 m
 *           high), "aar-f" (5.18 m high), "aar-h" (6.17 m high) or { width, height }: the train's outline, where nothing
 *           solid may be (from `bottom`, 0.25 m, up). clearance (2.44 m, 8 ft): nothing solid closer to the middle than this,
 *           but for what is under clearanceAbove (1.3 m: platforms). lowWidth: the outline's width up to
 *           clearanceAbove, where platforms stand closer than the gauge's width. Hide the trains, or ignore() them
 *   seeds   [[x,y,z]]: points people can stand on, where the floors check's flood fill starts (besides the people)
 *   isSign  (object) -> { w, h, faces? } | null. Default: object.userData.sign = { w, h }, its faces the child meshes,
 *           each a w x h rectangle centred on its origin and facing its local +z (a two-sided sign: two planes back
 *           to back, or apart either side of a box)
 *   locate  (Vector3) -> { name: number, ... }: positions in the project's own coordinates, added to each issue's `at`
 *   A model can also declare its own area: any object in the scene with userData.lintArea = { name, min: [x,y,z],
 *           max: [x,y,z], seeds?: [[x,y,z]], people?: [{ position: [x,y,z], radius?, kind? }] }, all in that object's own
 *           frame (it may be moved or scaled, not turned). It is checked like an area passed in; its people join `people`
 *           (their group the area's name), and its issues' `at` also gives `local`, the point in that object's frame.
 *   options see DEFAULTS below
 *
 * Each issue: { type, area, at: { x, y, z, ...locate }, amount, what, objects: [descriptions], cam: { from, to } }.
 * render?(from, to) -> { data, width, height } (RGBA, like ImageData): with options.confirmFlicker, keeps only the
 * flicker that shows up in pictures.
 */
export function lintScene({ THREE, scene, areas = [], paths = [], people = [], peopleMeshes = [], seeds = [], isSign, locate, render, options = {} }) {
  const DEFAULTS = {
    only: ["signs", "people", "floors", "sky", "flicker", "tracks"],   // which checks to run
    area: null,              // only the areas whose name contains this (people in them; signs within signMargin of them)
    signMargin: 50,          // m: with `area`, the signs this far around the chosen areas
    step: 0.25,              // m: the floors check's grid spacing
    minStep: 0.01,           // m: the smallest step reported (and the tolerance for "the same level")
    maxStep: 0.30,           // m: the biggest step a person takes (bigger is a wall or a drop; not reported, not walked)
    headroom: 1.9,           // m: clear height above a walking surface
    curbs: [0.15],           // m: step heights that are curbs, not defects (median of a run of steps)
    curbTolerance: 0.007,    // m: +- around each curb height
    instancedStairs: true,   // steps onto an InstancedMesh are stair treads (not reported)
    stairRepeat: 0.6,        // m: the same step again within this distance is a stair (not reported)
    minCut: 0.03,            // m: how far in from a sign's edge something must reach to count as cutting it
    signSlab: 0.01,          // m: the slab either side of a sign face that counts as "in" it
    signClearance: 0.5,      // m: how far out from a sign face the blocked check looks
    personRadius: 0.5,       // m: a person's radius when none is given
    personGap: 0.03,         // m: how far a body may reach into a structure before it is reported
    floorGap: 0.03,          // m: how far feet may be from the floor (above or below)
    maxColumns: 4e6,         // the most floor columns per area (a bigger area is skipped, with a note in stats)
    probe: null,             // [[x, z], ...]: list the surfaces found at those points in stats.probe
    domeMin: 500,            // m: a BackSide mesh this big or bigger is a sky dome
    domeOffCenter: 0.25,     // a camera further than this share of a dome's radius from its axis is reported
    viewpoints: [],          // [[x, y, z], ...]: camera positions to check against the sky domes, besides the scene's cameras
    flickerGap: 0.005,       // m: two surfaces this close, parallel and overlapping, flicker (z-fighting)
    flickerMinArea: 0.0025,  // m²: the least overlap reported (5 x 5 cm)
    confirmFlicker: false,   // with render(): keep only the flicker that shows in pictures (see confirmFlicker below)
    confirmMix: 0.05,        // the share of the overlap's pixels that must show the "wrong" surface to count as flicker
    confirmDistances: [3, 15, 60],   // m: how far back the confirming pictures are taken from
  };
  const O = { ...DEFAULTS, ...options };
  if (typeof O.only === "string") O.only = O.only.split(",");
  const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  const t0 = now(), stats = {};
  scene.updateMatrixWorld(true);
  const want = (k) => O.only.includes(k);
  const num = (v, d) => (v == null || v === "" ? d : +v);
  const V = (p, d = 0) => p == null ? null : p.isVector3 ? p.clone() : Array.isArray(p) ? new THREE.Vector3(num(p[0], d), num(p[1], d), num(p[2], d)) : new THREE.Vector3(num(p.x, d), num(p.y, d), num(p.z, d));

  /* ---- inputs ---- */
  // areas the scene's own models declare (userData.lintArea, in the object's frame), added to those passed in
  const declared = [], declaredPeople = [];
  scene.traverse((o) => {
    const D = o.userData && o.userData.lintArea; if (!D) return;
    const P = (q) => V(q).applyMatrix4(o.matrixWorld), lo = P(D.min), hi = P(D.max);
    const y = (q, k, d) => (q == null || q[1] == null ? d : k);   // a null y stays unbounded
    declared.push({ name: D.name, min: [Math.min(lo.x, hi.x), y(D.min, Math.min(lo.y, hi.y), null), Math.min(lo.z, hi.z)],
      max: [Math.max(lo.x, hi.x), y(D.max, Math.max(lo.y, hi.y), null), Math.max(lo.z, hi.z)], seeds: (D.seeds || []).map(P), inv: o.matrixWorld.clone().invert() });
    for (const q of D.people || []) declaredPeople.push({ position: P(q.position), radius: q.radius, name: q.kind, group: D.name });
  });
  const AREAS = [...areas, ...declared].map((A, ai) => {
    const b = A.isBox3 ? A : A.box || A;
    return { name: A.name || b.name || `area ${ai + 1}`, min: V(b.min, -Infinity), max: V(b.max, Infinity), seeds: (A.seeds || []).map((p) => V(p)), inv: A.inv || null };
  });
  const inArea = (A, p, m = 0) => p.x >= A.min.x - m && p.x <= A.max.x + m && p.z >= A.min.z - m && p.z <= A.max.z + m;
  const match = (A) => !O.area || A.name.toLowerCase().includes(String(O.area).toLowerCase());
  const areaOf = (p) => AREAS.find((A) => inArea(A, p) && p.y >= A.min.y - 3 && p.y <= A.max.y + 3) || null;
  const chosen = AREAS.filter(match);
  const PEOPLE = [...people, ...declaredPeople].map((P, k) => {
    const pos = P.position ? V(P.position) : P.object ? P.object.getWorldPosition(new THREE.Vector3()) : null;
    return { k, pos, r: P.radius ?? O.personRadius, object: P.object || null, group: P.group, name: P.name || P.kind || "person" };
  }).filter((P) => P.pos);
  const SEEDS = seeds.map((p) => V(p));
  const excluded = new Set();
  for (const P of PEOPLE) if (P.object) P.object.traverse((o) => excluded.add(o));
  for (const m of peopleMeshes) m.traverse((o) => excluded.add(o));

  /* ---- reporting positions ---- */
  const r2 = (v) => +v.toFixed(2);
  const where = (p) => {
    const out = { x: r2(p.x), y: +p.y.toFixed(3), z: r2(p.z) }, A = areaOf(p);
    if (A && A.inv) out.local = p.clone().applyMatrix4(A.inv).toArray().map(r2);   // (in a declared area: its own frame)
    if (locate) { const q = locate(p.clone()) || {}; for (const k in q) out[k] = typeof q[k] === "number" ? r2(q[k]) : q[k]; }
    return out;
  };
  // a short label for a point: the project's own coordinates if locate() gives them, or world x, z
  const label = (p) => {
    const q = locate ? locate(p.clone()) || {} : null;
    return q && Object.keys(q).length ? Object.entries(q).map(([k, v]) => `${k} ${typeof v === "number" ? v.toFixed(2) : v}`).join(", ") : `x ${p.x.toFixed(2)}, z ${p.z.toFixed(2)}`;
  };
  // a camera for a still: from and to, world points
  const cam = (from, to) => ({ from: [from.x, from.y, from.z].map(r2), to: [to.x, to.y, to.z].map(r2) });

  /* ---- where to look, in 32 m cells: the areas, the people and the signs ---- */
  const CC = 32, ck = (cx, cz) => (cx + 4096) * 8192 + (cz + 4096), interest = new Set();
  const markBox = (x0, z0, x1, z1) => { for (let cx = Math.floor(x0 / CC); cx <= Math.floor(x1 / CC); cx++) for (let cz = Math.floor(z0 / CC); cz <= Math.floor(z1 / CC); cz++) interest.add(ck(cx, cz)); };
  for (const A of chosen) if (isFinite(A.min.x + A.max.x + A.min.z + A.max.z)) markBox(A.min.x - 2, A.min.z - 2, A.max.x + 2, A.max.z + 2);
  const spots = PEOPLE.filter((P) => !O.area || chosen.some((A) => inArea(A, P.pos)));
  if (want("people")) for (const P of spots) markBox(P.pos.x - 2, P.pos.z - 2, P.pos.x + 2, P.pos.z + 2);
  const defaultIsSign = (o) => (o.userData && o.userData.sign ? { w: o.userData.sign.w, h: o.userData.sign.h } : null);
  const signs = [];
  scene.traverseVisible((o) => {
    if (excluded.has(o)) return;
    const s = (isSign || defaultIsSign)(o);
    if (s) signs.push({ g: o, w: s.w, h: s.h, faces: s.faces || (o.isMesh ? [o] : o.children.filter((f) => f.isMesh)) });
  });
  const sel = signs.filter((s) => !O.area || chosen.some((A) => inArea(A, s.g.getWorldPosition(new THREE.Vector3()), O.signMargin)));
  if (want("signs")) for (const s of sel) { const p = s.g.getWorldPosition(new THREE.Vector3()), r = Math.max(s.w, s.h) / 2 + 1; markBox(p.x - r, p.z - r, p.x + r, p.z + r); }

  /* ---- the scene's triangles there, in world space, binned in 1 m cells (bigger ones in their 32 m cell) ---- */
  const owners = [];
  const signOf = new Map(); signs.forEach((s, i) => { s.g.traverse((o) => signOf.set(o, i)); for (const f of s.faces) signOf.set(f, i); });
  let T = new Float64Array(9 * 65536), TO = new Int32Array(65536), nT = 0;
  const rim = new Map(), RIM = new Set();   // (and the big ones in the cells just outside, for the small triangles that stick out of the edge)
  for (const k of interest) for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const q = k + a * 8192 + b; if (!interest.has(q)) RIM.add(q); }
  const fine = new Map(), big = new Map(), fk = (fx, fz) => (fx + 65536) * 131072 + (fz + 65536);
  const push = (m, k, i) => { const a = m.get(k); if (a) a.push(i); else m.set(k, [i]); };
  const skipMat = (mt) => !mt || mt.visible === false || mt.isShadowMaterial || mt.colorWrite === false || mt.blending === THREE.AdditiveBlending
    || (mt.transparent && (mt.opacity < 0.05 || mt.depthWrite === false)) || mt.side === THREE.BackSide;
  const v = new THREE.Vector3(), box = new THREE.Box3(), M = new THREE.Matrix4(), IM = new THREE.Matrix4();
  const touches = (b) => { for (let cx = Math.floor(b.min.x / CC); cx <= Math.floor(b.max.x / CC); cx++) for (let cz = Math.floor(b.min.z / CC); cz <= Math.floor(b.max.z / CC); cz++) if (interest.has(ck(cx, cz))) return true; return false; };
  const addMesh = (o, mw, owner) => {
    const g = o.geometry, P = g.attributes.position, n = P.count, W = new Float64Array(n * 3), e = mw.elements;
    for (let i = 0; i < n; i++) {
      const x = P.getX(i), y = P.getY(i), z = P.getZ(i), w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15]);
      W[i * 3] = (e[0] * x + e[4] * y + e[8] * z + e[12]) * w; W[i * 3 + 1] = (e[1] * x + e[5] * y + e[9] * z + e[13]) * w; W[i * 3 + 2] = (e[2] * x + e[6] * y + e[10] * z + e[14]) * w;
    }
    const I = g.index ? g.index.array : null, nt = (I ? I.length : n) / 3;
    const start = g.drawRange ? g.drawRange.start / 3 | 0 : 0, end = Math.min(nt, g.drawRange && isFinite(g.drawRange.count) ? (g.drawRange.start + g.drawRange.count) / 3 | 0 : nt);
    for (let t = start; t < end; t++) {
      const a = I ? I[t * 3] : t * 3, b = I ? I[t * 3 + 1] : t * 3 + 1, c = I ? I[t * 3 + 2] : t * 3 + 2;
      const x0 = Math.min(W[a * 3], W[b * 3], W[c * 3]), x1 = Math.max(W[a * 3], W[b * 3], W[c * 3]);
      const z0 = Math.min(W[a * 3 + 2], W[b * 3 + 2], W[c * 3 + 2]), z1 = Math.max(W[a * 3 + 2], W[b * 3 + 2], W[c * 3 + 2]);
      const cx0 = Math.floor(x0 / CC), cx1 = Math.floor(x1 / CC), cz0 = Math.floor(z0 / CC), cz1 = Math.floor(z1 / CC);
      let hit = false;
      for (let cx = cx0; cx <= cx1 && !hit; cx++) for (let cz = cz0; cz <= cz1; cz++) if (interest.has(ck(cx, cz))) { hit = true; break; }
      if (!hit) continue;
      if (nT >= TO.length) { const T2 = new Float64Array(T.length * 2); T2.set(T); T = T2; const O2 = new Int32Array(TO.length * 2); O2.set(TO); TO = O2; }
      const j = nT * 9;
      for (let k = 0; k < 3; k++) { const vi = k === 0 ? a : k === 1 ? b : c; T[j + k * 3] = W[vi * 3]; T[j + k * 3 + 1] = W[vi * 3 + 1]; T[j + k * 3 + 2] = W[vi * 3 + 2]; }
      TO[nT] = owner;
      if (x1 - x0 > 16 || z1 - z0 > 16) { for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) { const k = ck(cx, cz); if (interest.has(k)) push(big, k, nT); else if (RIM.has(k)) push(rim, k, nT); } }
      else for (let fx = Math.floor(x0); fx <= Math.floor(x1); fx++) for (let fz = Math.floor(z0); fz <= Math.floor(z1); fz++) push(fine, fk(fx, fz), nT);
      nT++;
    }
  };
  scene.traverseVisible((o) => {
    if (!o.isMesh || o.isSprite || !o.layers.isEnabled(0) || !o.geometry?.attributes?.position || excluded.has(o)) return;
    const mt = Array.isArray(o.material) ? o.material[0] : o.material;
    if (skipMat(mt)) return;
    const g = o.geometry; if (!g.boundingBox) g.computeBoundingBox();
    const owner = owners.length;
    owners.push({ o, inst: !!o.isInstancedMesh, sign: signOf.has(o) ? signOf.get(o) : -1, glass: !!(mt.transparent && mt.opacity < 0.9) });
    if (o.isInstancedMesh) {
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, IM); M.multiplyMatrices(o.matrixWorld, IM);
        if (touches(box.copy(g.boundingBox).applyMatrix4(M))) addMesh(o, M, owner);
      }
    } else if (touches(box.copy(g.boundingBox).applyMatrix4(o.matrixWorld))) addMesh(o, o.matrixWorld, owner);
  });
  stats.triangles = nT; stats.gatherSeconds = +((now() - t0) / 1000).toFixed(1);

  // what an object is, for the report: its name (or its parents'), material and color
  const describe = (owner) => {
    const { o, inst, glass } = owners[owner];
    let name = ""; for (let p = o; p && !name; p = p.parent) name = p.name;
    const mt = Array.isArray(o.material) ? o.material[0] : o.material, col = mt.color ? "#" + mt.color.getHexString() : "";
    const tex = mt.map?.image?.src ? " " + mt.map.image.src.split("/").pop().slice(0, 40) : mt.map ? " textured" : "";
    return `${name ? `"${name}" ` : ""}${mt.type.replace("Material", "")} ${col}${tex}${inst ? " (instanced)" : ""}${glass ? " (see-through)" : ""}`;
  };
  const NONE = [];
  // the triangles whose cells touch a box (x0..x1, z0..z1), each once
  const stamp = new Int32Array(nT); let stampN = 0;
  const near = (x0, z0, x1, z1) => {
    stampN++; const out = [];
    const add = (a) => { if (a) for (const i of a) if (stamp[i] !== stampN) { stamp[i] = stampN; out.push(i); } };
    for (let fx = Math.floor(x0); fx <= Math.floor(x1); fx++) for (let fz = Math.floor(z0); fz <= Math.floor(z1); fz++) add(fine.get(fk(fx, fz)));
    // (of the big ones in those cells, only those whose own bounds come within 4 m of the box)
    const X0 = x0 - 4, X1 = x1 + 4, Z0 = z0 - 4, Z1 = z1 + 4;
    for (let cx = Math.floor(x0 / CC); cx <= Math.floor(x1 / CC); cx++) for (let cz = Math.floor(z0 / CC); cz <= Math.floor(z1 / CC); cz++) for (const i of big.get(ck(cx, cz)) || NONE) {
      if (stamp[i] === stampN) continue; stamp[i] = stampN;
      const j = i * 9;
      if (Math.max(T[j], T[j + 3], T[j + 6]) >= X0 && Math.min(T[j], T[j + 3], T[j + 6]) <= X1 && Math.max(T[j + 2], T[j + 5], T[j + 8]) >= Z0 && Math.min(T[j + 2], T[j + 5], T[j + 8]) <= Z1) out.push(i);
    }
    return out;
  };
  // the big triangles over one 1 m cell: each 32 m cell's are sorted into its 1 m cells the first time one is asked for,
  // by the triangle's own outline (not its bounds) with a little to spare, so a floor point or a small triangle isn't
  // tested against every big triangle within 32 m
  const bigIn = new Map(), SPARE = Math.max(0.02, 4 * O.flickerGap);
  const bigAt = (fx, fz) => {
    const cx = Math.floor(fx / CC), cz = Math.floor(fz / CC), k = ck(cx, cz), list = big.get(k) || rim.get(k); if (!list) return NONE;
    let cells = bigIn.get(k);
    if (!cells) {
      cells = new Array(CC * CC); bigIn.set(k, cells);
      for (const i of list) {
        const j = i * 9, X = [T[j], T[j + 3], T[j + 6]], Z = [T[j + 2], T[j + 5], T[j + 8]], h = 0.5 + SPARE;
        const x0 = Math.max(0, Math.floor(Math.min(...X) - SPARE) - cx * CC), x1 = Math.min(CC - 1, Math.floor(Math.max(...X) + SPARE) - cx * CC);
        const z0 = Math.max(0, Math.floor(Math.min(...Z) - SPARE) - cz * CC), z1 = Math.min(CC - 1, Math.floor(Math.max(...Z) + SPARE) - cz * CC);
        for (let a = x0; a <= x1; a++) for (let b = z0; b <= z1; b++) {
          const mx = cx * CC + a + 0.5, mz = cz * CC + b + 0.5; let apart = false;
          for (let e = 0; e < 3 && !apart; e++) {             // is one of its edges a line with the whole cell on the far side?
            const f = (e + 1) % 3, g = (e + 2) % 3, nx = Z[f] - Z[e], nz = X[e] - X[f], s = (X[g] - X[e]) * nx + (Z[g] - Z[e]) * nz;
            const at = (mx - X[e]) * nx + (mz - Z[e]) * nz, r = h * (Math.abs(nx) + Math.abs(nz));
            apart = Math.min(0, s) > at + r || Math.max(0, s) < at - r;
          }
          if (!apart) (cells[a * CC + b] ||= []).push(i);
        }
      }
    }
    return cells[(fx - cx * CC) * CC + (fz - cz * CC)] || NONE;
  };
  // every triangle over the 1 m cell that a point is in
  let overKey = NaN, overList = NONE;
  const over = (x, z) => {
    const fx = Math.floor(x), fz = Math.floor(z), k = fk(fx, fz);
    if (k !== overKey) { overKey = k; overList = (fine.get(k) || NONE).concat(bigAt(fx, fz)); }
    return overList;
  };
  // Moller-Trumbore, both faces: distance along the ray (o, unit dir) to triangle i, or Infinity
  const rayTri = (ox, oy, oz, dx, dy, dz, i) => {
    const j = i * 9, ax = T[j], ay = T[j + 1], az = T[j + 2];
    const e1x = T[j + 3] - ax, e1y = T[j + 4] - ay, e1z = T[j + 5] - az, e2x = T[j + 6] - ax, e2y = T[j + 7] - ay, e2z = T[j + 8] - az;
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x, det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) return Infinity;
    const inv = 1 / det, tx = ox - ax, ty = oy - ay, tz = oz - az, u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) return Infinity;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, w = (dx * qx + dy * qy + dz * qz) * inv;
    if (w < 0 || u + w > 1) return Infinity;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    return t > 0 ? t : Infinity;
  };
  const triNormal = (i) => {
    const j = i * 9, e1 = [T[j + 3] - T[j], T[j + 4] - T[j + 1], T[j + 5] - T[j + 2]], e2 = [T[j + 6] - T[j], T[j + 7] - T[j + 1], T[j + 8] - T[j + 2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], l = Math.hypot(...n) || 1;
    return n.map((c) => c / l);
  };
  const N = new Float64Array(want("floors") || want("flicker") ? nT * 3 : 0);   // every triangle's normal, for the checks that keep asking
  for (let i = 0; i < N.length / 3; i++) { const n = triNormal(i); N[i * 3] = n[0]; N[i * 3 + 1] = n[1]; N[i * 3 + 2] = n[2]; }
  let lapAt = now();
  const lap = (k) => { const t = now(); stats[k + "Seconds"] = +((t - lapAt) / 1000).toFixed(1); lapAt = t; };
  // first hit along a ray among `cands`, leaving out triangles for which skip(i) is true
  const cast = (o, dir, len, cands, skip) => {
    let best = Infinity, bi = -1;
    for (const i of cands) { if (skip && skip(i)) continue; const t = rayTri(o.x, o.y, o.z, dir.x, dir.y, dir.z, i); if (t < best && t <= len) { best = t; bi = i; } }
    return bi < 0 ? null : { t: best, i: bi, owner: TO[bi] };
  };
  const issues = [];
  // a camera looking at p along -n from up to 3.2 m out, on whichever side (n or -n) is clear the furthest
  const lookAt = (p, n) => {
    const cs = near(p.x - 3.6, p.z - 3.6, p.x + 3.6, p.z + 3.6);
    const room = (dir) => { const hit = cast(p.clone().addScaledVector(dir, 0.01), dir, 3.5, cs); return hit ? hit.t - 0.25 : 3.2; };
    const a = room(n), nb = n.clone().negate(), b = room(nb), [dir, dist] = a >= b - 0.5 ? [n, a] : [nb, b];
    return cam(p.clone().addScaledVector(dir, Math.max(0.6, Math.min(3.2, dist))), p);
  };

  /* ======== 1. signs ======== */
  if (want("signs")) {
    let checked = 0, wallSigns = 0;
    const SL = O.signSlab;
    for (const sg of sel) {
      const si = signs.indexOf(sg), { g, w, h, faces } = sg;
      // each face is its own plane (a mesh facing its +z; the two faces of a sign may stand apart, either side of a box)
      const c = new THREE.Vector3().setFromMatrixPosition(g.matrixWorld), r = Math.hypot(w, h) / 2 + 0.7;
      const cands = near(c.x - r, c.z - r, c.x + r, c.z + r).filter((i) => owners[TO[i]].sign !== si);
      checked++;
      const A = areaOf(c), cuts = new Map(), covered = [], found = [];
      faces.forEach((f, fi) => {
        const mw = f.matrixWorld, inv = new THREE.Matrix4().copy(mw).invert(), sc = new THREE.Vector3().setFromMatrixScale(mw).x;
        const n = new THREE.Vector3(0, 0, 1).transformDirection(mw), fc = new THREE.Vector3().setFromMatrixPosition(mw);
        // (a) cut: triangles in a slab signSlab either side of the plane, inside the rectangle shrunk by signSlab
        const E = SL / sc, X = w / 2 - SL / sc, Y = h / 2 - SL / sc, L = new THREE.Vector3();
        for (const i of cands) {
          const j = i * 9; let poly = [0, 3, 6].map((k) => L.set(T[j + k], T[j + k + 1], T[j + k + 2]).applyMatrix4(inv).toArray());
          const clip = (pts, ax, lim, sgn) => {             // keep sgn * p[ax] <= lim
            const out = [];
            for (let k = 0; k < pts.length; k++) {
              const a = pts[k], b = pts[(k + 1) % pts.length], da = sgn * a[ax] - lim, db = sgn * b[ax] - lim;
              if (da <= 0) out.push(a);
              if ((da < 0 && db > 0) || (da > 0 && db < 0)) { const t = da / (da - db); out.push(a.map((q, m) => q + (b[m] - q) * t)); }
            }
            return out;
          };
          for (const [ax, lim] of [[0, X], [1, Y]]) { poly = clip(poly, ax, lim, 1); poly = clip(poly, ax, lim, -1); if (!poly.length) break; }
          if (!poly.length) continue;
          const zs = poly.map((p) => p[2] * sc);              // how far it reaches either side of the plane, within the rectangle
          poly = clip(clip(poly, 2, E, 1), 2, E, -1);
          if (!poly.length) continue;
          // how far in from the sign's edge it reaches (m): at its vertices, and where its edges cross the sign's centre lines
          // (a post through the whole height of a sign has every vertex on the top or bottom edge)
          const pts = poly.slice();
          for (let k = 0; k < poly.length; k++) { const a = poly[k], b = poly[(k + 1) % poly.length];
            for (const ax of [0, 1]) if ((a[ax] < 0 && b[ax] > 0) || (a[ax] > 0 && b[ax] < 0)) { const t = a[ax] / (a[ax] - b[ax]); pts.push(a.map((q, m) => q + (b[m] - q) * t)); } }
          const depth = Math.max(...pts.map((p) => Math.min(w / 2 - Math.abs(p[0]), h / 2 - Math.abs(p[1])))) * sc;
          const k = TO[i], cur = cuts.get(k) || { depth: 0, zmin: Infinity, zmax: -Infinity, n };
          if (depth > cur.depth) { cur.depth = depth; cur.p = new THREE.Vector3(...poly[0]).applyMatrix4(mw); cur.n = n; }
          // (front/back as seen from the first face; a later face's own front is the sign's back)
          const zf = fi ? zs.map((z) => -z) : zs;
          cur.zmin = Math.min(cur.zmin, ...zf); cur.zmax = Math.max(cur.zmax, ...zf); cuts.set(k, cur);
        }
        // (b) blocked: rays straight out from a grid on the face
        const NX = 14, NY = 5; let blocked = 0; const dists = [], hitBy = new Map(); let first = null;
        for (let a = 0; a < NX; a++) for (let b = 0; b < NY; b++) {
          const p = new THREE.Vector3((((a + 0.5) / NX) - 0.5) * w * 0.97, (((b + 0.5) / NY) - 0.5) * h * 0.97, 0).applyMatrix4(mw).addScaledVector(n, 0.003);
          const hit = cast(p, n, O.signClearance, cands);
          if (hit) { blocked++; dists.push(hit.t); hitBy.set(hit.owner, (hitBy.get(hit.owner) || 0) + 1); if (!first) first = p; }
        }
        if (!blocked) return;
        if (blocked === NX * NY) { covered.push(fi); return; }   // facing a wall or inside a sign box: fine, if another face is clear
        const share = blocked / (NX * NY);
        found.push({ type: "sign-blocked", area: A?.name, at: where(first), amount: +share.toFixed(2),
          what: `${fi ? "back" : "front"} of a ${w} x ${h} m sign is ${(share * 100).toFixed(0)}% hidden by something ${(Math.min(...dists) * 100).toFixed(0)}-${(Math.max(...dists) * 100).toFixed(0)} cm in front of it`,
          objects: [...hitBy].sort((p, q) => q[1] - p[1]).map(([k, cnt]) => `${describe(k)}: ${cnt} of ${NX * NY} points`), cam: lookAt(fc, n) });
      });
      for (const [k, cu] of cuts) {
        if (cu.depth < O.minCut) continue;                  // (a hanger rod meeting the top edge reaches only a little way in)
        const through = cu.zmin < -SL && cu.zmax > SL;
        issues.push({ type: through ? "sign-cut" : "sign-flush", area: A?.name, at: where(cu.p), amount: +cu.depth.toFixed(3),
          what: through ? `${w} x ${h} m sign is cut through by another object (it reaches ${(-cu.zmin * 100).toFixed(0)} cm behind and ${(cu.zmax * 100).toFixed(0)} cm in front), ${(cu.depth * 100).toFixed(0)} cm in from the sign's edge`
            : `${w} x ${h} m sign touches another object within ${(SL * 100).toFixed(0)} cm of its ${cu.zmax > -cu.zmin ? "front" : "back"} face (coplanar: z-fighting risk), ${(cu.depth * 100).toFixed(0)} cm in from its edge; the object reaches ${(Math.max(cu.zmax, -cu.zmin) * 100).toFixed(0)} cm out`,
          objects: [describe(k)], cam: lookAt(cu.p, cu.n) });
      }
      issues.push(...found);
      if (covered.length === 1) wallSigns++;
      if (faces.length && covered.length === faces.length) issues.push({ type: "sign-blocked", area: A?.name, at: where(c), amount: 1,
        what: `every face of a ${w} x ${h} m sign is covered (something within ${(O.signClearance * 100).toFixed(0)} cm of each)`, objects: [], cam: lookAt(c, new THREE.Vector3(0, 0, 1).transformDirection(g.matrixWorld)) });
    }
    stats.signs = checked; stats.signsOnWalls = wallSigns;
  }

  lap("signs");

  /* ======== 2. people ======== */
  if (want("people")) {
    // each person's own vertices: their object's, and those of the crowd meshes nearest their spot
    const verts = spots.map(() => []);
    spots.forEach((P, s) => { if (P.object) P.object.traverse((m) => {
      if (!m.isMesh || !m.geometry?.attributes?.position) return;
      const A = m.geometry.attributes.position; for (let i = 0; i < A.count; i++) { v.fromBufferAttribute(A, i).applyMatrix4(m.matrixWorld); verts[s].push(v.x, v.y, v.z); }
    }); });
    // (the spots by 1.6 m cell, each in its own and the eight around it: a vertex looks only at the spots near it)
    const spotsAt = new Map(), sk = (a, b) => a * 1048576 + b;
    spots.forEach((o, s) => { const a = Math.floor(o.pos.x / 1.6), b = Math.floor(o.pos.z / 1.6); for (let i = -1; i <= 1; i++) for (let k = -1; k <= 1; k++) push(spotsAt, sk(a + i, b + k), s); });
    for (const root of peopleMeshes) root.traverse((m) => {
      if (!m.isMesh || !m.geometry?.attributes?.position) return;
      const A = m.geometry.attributes.position, mw = m.matrixWorld;
      for (let i = 0; i < A.count; i++) {
        v.fromBufferAttribute(A, i).applyMatrix4(mw);
        let bi = -1, bd = 1.6 ** 2;
        for (const s of spotsAt.get(sk(Math.floor(v.x / 1.6), Math.floor(v.z / 1.6))) || NONE) { const q = spots[s].pos, dd = (q.x - v.x) ** 2 + (q.z - v.z) ** 2; if (dd < bd && v.y > q.y - 0.2 && v.y < q.y + 2.3) { bd = dd; bi = s; } }
        if (bi >= 0) verts[bi].push(v.x, v.y, v.z);
      }
    });
    const hull = (pts) => {                                   // 2D convex hull (x, z)
      pts = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), lo = [], up = [];
      for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
      for (const p of pts.reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
      return lo.slice(0, -1).concat(up.slice(0, -1));
    };
    const inHull = (H, x, z) => H.length > 2 && H.every((a, k) => { const b = H[(k + 1) % H.length]; return (b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0]) >= 0; });
    const hulls = verts.map((Vs) => { const pts = []; for (let i = 0; i < Vs.length; i += 3) pts.push([Vs[i], Vs[i + 2]]); return pts.length > 2 ? hull(pts) : []; });
    const aname = (P) => areaOf(P.pos)?.name;
    // overlaps: two of the same group closer than the sum of their radii; confirmed when one's vertices fall in the other's outline
    for (let a = 0; a < spots.length; a++) for (let b = a + 1; b < spots.length; b++) {
      const A = spots[a], B = spots[b]; if (A.group !== B.group) continue;
      const dist = Math.hypot(A.pos.x - B.pos.x, A.pos.z - B.pos.z), need = A.r + B.r;
      if (dist >= need || Math.abs(A.pos.y - B.pos.y) > 1.5) continue;
      let inside = 0; const Va = verts[a], Vb = verts[b];
      for (let i = 0; i < Va.length; i += 3) if (inHull(hulls[b], Va[i], Va[i + 2])) inside++;
      for (let i = 0; i < Vb.length; i += 3) if (inHull(hulls[a], Vb[i], Vb[i + 2])) inside++;
      const mid = A.pos.clone().lerp(B.pos, 0.5);
      issues.push({ type: "people-overlap", area: aname(A), at: where(mid), amount: +(need - dist).toFixed(2),
        what: `${A.name} and ${B.name} ${dist.toFixed(2)} m apart (their radii add to ${need.toFixed(2)} m)${!Va.length || !Vb.length ? "" : inside ? `; ${inside} vertices of one inside the other's outline` : "; outlines do not overlap"}`,
        objects: [`${A.name} at ${label(A.pos)}`, `${B.name} at ${label(B.pos)}`],
        cam: cam(mid.clone().add(new THREE.Vector3(2.5, 1.4, 2.5)), mid.clone().setY(mid.y + 0.9)) });
    }
    // in a structure: rays from the body's centre at three heights in 12 directions, each as long as the body reaches that
    // way (its own vertices in a 30-degree sector; its radius without vertices); off the floor: the floor straight below
    const BANDS = [[0.25, 0.6], [0.6, 1.2], [1.2, 1.9]], COS15 = Math.cos(Math.PI / 12);
    spots.forEach((A, s) => {
      const p = A.pos, R = Math.max(1.7, A.r + 0.2), cands = near(p.x - R, p.z - R, p.x + R, p.z + R), Vs = verts[s];
      let worst = null;
      // how far the body reaches in each band and each 30-degree sector, in one pass over its vertices
      const REACH = new Float64Array(BANDS.length * 12).fill(Vs.length ? 0 : A.r);
      for (let i = 0; i < Vs.length; i += 3) {
        const ry = Vs[i + 1] - p.y, rx = Vs[i] - p.x, rz = Vs[i + 2] - p.z, l = Math.sqrt(rx * rx + rz * rz); if (!(l > 0)) continue;
        const k = (Math.round(Math.atan2(rz, rx) / (Math.PI / 6)) + 12) % 12, ang = k * Math.PI / 6;
        if ((rx * Math.cos(ang) + rz * Math.sin(ang)) / l <= COS15) continue;
        for (let b = 0; b < BANDS.length; b++) if (ry >= BANDS[b][0] && ry <= BANDS[b][1] && l > REACH[b * 12 + k]) REACH[b * 12 + k] = l;
      }
      for (const [bi, [y0, y1]] of BANDS.entries()) for (let k = 0; k < 12; k++) {
        const ang = k * Math.PI / 6, dx = Math.cos(ang), dz = Math.sin(ang);
        const reach = REACH[bi * 12 + k];
        if (reach < 0.05) continue;
        const o = new THREE.Vector3(p.x, p.y + (y0 + y1) / 2, p.z), hit = cast(o, new THREE.Vector3(dx, 0, dz), reach, cands);
        if (hit && reach - hit.t >= O.personGap && (!worst || reach - hit.t > worst.depth)) worst = { depth: reach - hit.t, hit, o, dir: [dx, dz] };
      }
      if (worst) {
        const hp = worst.o.clone().add(new THREE.Vector3(worst.dir[0] * worst.hit.t, 0, worst.dir[1] * worst.hit.t));
        issues.push({ type: "person-in-structure", area: aname(A), at: where(hp), amount: +worst.depth.toFixed(2),
          what: `${A.name} (${label(p)}) reaches ${(worst.depth * 100).toFixed(0)} cm into something`,
          objects: [describe(worst.hit.owner)], cam: cam(p.clone().add(new THREE.Vector3(2.2, 1.5, 2.2)), p.clone().setY(p.y + 0.9)) });
      }
      const o = new THREE.Vector3(p.x, p.y + 0.3, p.z), hit = cast(o, new THREE.Vector3(0, -1, 0), 3, cands);
      const gap = hit ? 0.3 - hit.t : -Infinity;              // + : floor above their feet (sunk in); - : below (floating)
      if (Math.abs(gap) > O.floorGap) {
        issues.push({ type: "person-off-floor", area: aname(A), at: where(p), amount: isFinite(gap) ? +gap.toFixed(3) : null,
          what: `${A.name} (${label(p)}): ${!hit ? "no floor within 2.7 m below their feet" : gap > 0 ? `feet ${(gap * 100).toFixed(1)} cm below the surface they stand on` : `floating ${(-gap * 100).toFixed(1)} cm above the floor`}`,
          objects: hit ? [describe(hit.owner)] : [], cam: cam(p.clone().add(new THREE.Vector3(2.2, 1.2, 2.2)), p.clone().setY(p.y + 0.5)) });
      }
    });
    stats.people = spots.length;
  }

  lap("people");

  /* ======== 3. floors: small steps between walking surfaces ======== */
  if (want("floors")) {
    const STEP = O.step, CLEAR = O.headroom, MAXSTEP = O.maxStep, MINSTEP = O.minStep, OFF = 0.0137;  // off the models' round numbers
    let cols = 0, curbs = 0, walkable = 0;
    const skipped = [];
    for (const A of chosen) {
      if (!isFinite(A.min.x + A.max.x + A.min.z + A.max.z)) { skipped.push(`${A.name}: unbounded in x or z`); continue; }
      const ND = Math.ceil((A.max.x - A.min.x) / STEP) + 1, NL = Math.ceil((A.max.z - A.min.z) / STEP) + 1;
      if (ND * NL > O.maxColumns) { skipped.push(`${A.name}: ${ND * NL} columns (more than maxColumns)`); continue; }
      // each column: the surfaces (normal y > 0.7) in the area's height range: { y, i (triangle), flat, inst, room, reach }
      const grid = new Array(ND * NL), pos = new Float64Array(ND * NL * 2);
      for (let a = 0; a < ND; a++) for (let b = 0; b < NL; b++) {
        const x = A.min.x + a * STEP + OFF, z = A.min.z + b * STEP + OFF, id = a * NL + b;
        pos[id * 2] = x; pos[id * 2 + 1] = z;
        const hits = [];
        for (const i of over(x, z)) {
          const j = i * 9;                                  // a vertical ray: the point in the triangle's xz shadow
          const ax = T[j], az = T[j + 2], bx = T[j + 3], bz = T[j + 5], cx = T[j + 6], cz = T[j + 8];
          const den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz); if (Math.abs(den) < 1e-12) continue;
          const l1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / den, l2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / den, l3 = 1 - l1 - l2;
          if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
          hits.push({ y: l1 * T[j + 1] + l2 * T[j + 4] + l3 * T[j + 7], i });
        }
        hits.sort((p, q) => q.y - p.y);                     // top down
        const surf = [];
        for (let k = 0; k < hits.length; k++) {
          const ny = Math.abs(N[hits[k].i * 3 + 1]); if (ny < 0.7) continue;
          if (k && hits[k - 1].y - hits[k].y < 0.005) continue;   // the same surface twice (two triangles' shared edge, or a double face)
          let room = Infinity; for (let m = k - 1; m >= 0; m--) if (hits[m].y - hits[k].y > 0.005) { room = hits[m].y - hits[k].y; break; }
          if (hits[k].y < A.min.y || hits[k].y > A.max.y) continue;
          surf.push({ y: hits[k].y, i: hits[k].i, flat: ny > 0.95, inst: owners[TO[hits[k].i]].inst, room, reach: false });
        }
        grid[id] = surf;
      }
      cols += ND * NL;
      // the plane of triangle i, at (x, z)
      const planeY = (i, x, z) => { const j = i * 9; return T[j + 1] - (N[i * 3] * (x - T[j]) + N[i * 3 + 2] * (z - T[j + 2])) / N[i * 3 + 1]; };
      // walkable: reached from the seeds (the area's and the global ones in it, and the people in it; else the topmost
      // surface with headroom at the area's centre), across neighbours no more than maxStep apart
      const inY = (p) => p.y >= A.min.y - 0.5 && p.y <= A.max.y + 0.5;
      const sd = [...A.seeds, ...SEEDS.filter((p) => inArea(A, p) && inY(p)), ...PEOPLE.filter((P) => inArea(A, P.pos) && inY(P.pos)).map((P) => P.pos)];
      if (!sd.length) sd.push(new THREE.Vector3((A.min.x + A.max.x) / 2, Infinity, (A.min.z + A.max.z) / 2));
      const queue = [];
      for (const p of sd) {
        const a = Math.round((p.x - A.min.x - OFF) / STEP), b = Math.round((p.z - A.min.z - OFF) / STEP);
        if (a < 0 || a >= ND || b < 0 || b >= NL) continue;
        const id = a * NL + b;
        for (const s of grid[id]) if ((p.y === Infinity || Math.abs(s.y - p.y) < 0.15) && s.room >= CLEAR && !s.reach) { s.reach = true; queue.push([id, s]); if (p.y === Infinity) break; }
      }
      const nbrs = (id) => { const a = Math.floor(id / NL), b = id % NL, out = []; if (a > 0) out.push(id - NL); if (a < ND - 1) out.push(id + NL); if (b > 0) out.push(id - 1); if (b < NL - 1) out.push(id + 1); return out; };
      let walk = 0;
      while (queue.length) { walk++;
        const [id, s] = queue.pop();
        for (const n of nbrs(id)) for (const t of grid[n]) if (!t.reach && t.room >= CLEAR && Math.abs(t.y - s.y) <= MAXSTEP + 0.005) { t.reach = true; queue.push([n, t]); }
      }
      walkable += walk;
      if (O.probe) for (const [px, pz] of O.probe) {         // the surfaces at those points (for checking the check)
        const a = Math.round((px - A.min.x - OFF) / STEP), b = Math.round((pz - A.min.z - OFF) / STEP);
        if (a >= 0 && a < ND && b >= 0 && b < NL) (stats.probe ||= []).push(`${A.name} x ${pos[(a * NL + b) * 2].toFixed(2)} z ${pos[(a * NL + b) * 2 + 1].toFixed(2)}: ${grid[a * NL + b].map((t) => `${t.y.toFixed(3)}${t.reach ? "*" : ""}${t.flat ? "" : "~"}${t.room < CLEAR ? "^" : ""}`).join(" ")}`);
      }
      // the steps: between neighbours (id, n), reached flat surfaces whose planes differ by minStep..maxStep at the midpoint
      const edges = [];
      const level = (id, y, i) => grid[id]?.find((t) => t.flat && Math.abs(planeY(t.i, pos[id * 2], pos[id * 2 + 1]) - planeY(i, pos[id * 2], pos[id * 2 + 1])) < 0.01);
      for (let id = 0; id < grid.length; id++) {
        const a = Math.floor(id / NL), b = id % NL;
        for (const [n, da, db] of [[id + 1, 0, 1], [id + NL, 1, 0]]) {
          if ((db && b === NL - 1) || (da && a === ND - 1)) continue;
          const mx = (pos[id * 2] + pos[n * 2]) / 2, mz = (pos[id * 2 + 1] + pos[n * 2 + 1]) / 2;
          for (const s of grid[id]) {
            if (!s.reach || !s.flat) continue;
            for (const t of grid[n]) {
              if (!t.reach || !t.flat) continue;
              const ys = planeY(s.i, mx, mz), yt = planeY(t.i, mx, mz), dh = Math.abs(ys - yt);
              if (dh < MINSTEP || dh > MAXSTEP) continue;
              if (O.instancedStairs && (s.inst || t.inst)) continue;          // stair treads
              // a decal or overlay: some surface on one side lines up (within minStep) with the other side's
              if (grid[id].some((u) => u.flat && Math.abs(planeY(u.i, mx, mz) - yt) < MINSTEP) || grid[n].some((u) => u.flat && Math.abs(planeY(u.i, mx, mz) - ys) < MINSTEP)) continue;
              // a ledge narrower than two samples, or one tread of a stair: each side must carry on one more sample
              const back = id - (n - id), fwd = n + (n - id);
              const inRange = (k, ref) => k >= 0 && k < grid.length && (Math.floor(k / NL) === Math.floor(ref / NL) || (n - id) === NL);
              if (!inRange(back, id) || !inRange(fwd, n) || !level(back, s.y, s.i) || !level(fwd, t.y, t.i)) continue;
              // a stair: the same step again within stairRepeat either way
              let stair = false;
              for (let k = 1; k <= Math.ceil(O.stairRepeat / STEP) && !stair; k++) for (const [p0, p1] of [[id - k * (n - id), n - k * (n - id)], [id + k * (n - id), n + k * (n - id)]]) {
                if (p0 < 0 || p1 < 0 || p0 >= grid.length || p1 >= grid.length) continue;
                const qx = (pos[p0 * 2] + pos[p1 * 2]) / 2, qz = (pos[p0 * 2 + 1] + pos[p1 * 2 + 1]) / 2;
                if (grid[p0].some((u) => u.flat && grid[p1].some((w2) => w2.flat && Math.abs(Math.abs(planeY(u.i, qx, qz) - planeY(w2.i, qx, qz)) - dh) < 0.02 && Math.abs(u.y - s.y) > 0.005 && Math.abs(u.y - t.y) > 0.005))) stair = true;
              }
              if (stair) continue;
              const sg2 = ys < yt ? -1 : 1, ux = (pos[n * 2] - pos[id * 2]) * sg2 / STEP, uz = (pos[n * 2 + 1] - pos[id * 2 + 1]) * sg2 / STEP;   // toward the lower side
              edges.push({ x: mx, z: mz, y: Math.max(ys, yt), dh, ux, uz, lo: ys < yt ? s : t, hi: ys < yt ? t : s });
            }
          }
        }
      }
      // neighbouring edges of about the same step: one issue
      const seen = new Array(edges.length).fill(false);
      for (let e = 0; e < edges.length; e++) {
        if (seen[e]) continue;
        const group = [e]; seen[e] = true;
        for (let g = 0; g < group.length; g++) {
          const Ed = edges[group[g]];
          for (let f = 0; f < edges.length; f++) if (!seen[f] && Math.hypot(edges[f].x - Ed.x, edges[f].z - Ed.z) < STEP * 2.1 && Math.abs(edges[f].y - Ed.y) < 0.35 && Math.abs(edges[f].dh - Ed.dh) < 0.03) { seen[f] = true; group.push(f); }
        }
        const E = group.map((k) => edges[k]), dhs = E.map((q) => q.dh).sort((p, q) => p - q), mid = E[Math.floor(E.length / 2)];
        // a curb: the run's median step is one of the curb heights
        const med = dhs[Math.floor(dhs.length / 2)];
        if (O.curbs.some((k) => Math.abs(med - k) <= O.curbTolerance)) { curbs++; continue; }
        const p = new THREE.Vector3(mid.x, mid.y, mid.z), los = new Set(E.map((q) => TO[q.lo.i])), his = new Set(E.map((q) => TO[q.hi.i]));
        const span = Math.max(...E.map((q) => Math.hypot(q.x - E[0].x, q.z - E[0].z)));
        const rng = (k) => `${Math.min(...E.map((q) => q[k])).toFixed(2)} to ${Math.max(...E.map((q) => q[k])).toFixed(2)}`;
        issues.push({ type: "floor-step", area: A.name, at: where(p), amount: +med.toFixed(3),
          what: `step of ${(med * 100).toFixed(1)} cm (${(dhs[0] * 100).toFixed(1)}-${(dhs[dhs.length - 1] * 100).toFixed(1)}) between walking surfaces, along ${(span + STEP).toFixed(2)} m (${E.length} samples), x ${rng("x")}, z ${rng("z")}`,
          objects: [`upper: ${[...his].map(describe).join("; ")}`, `lower: ${[...los].map(describe).join("; ")}`],
          cam: cam(p.clone().add(new THREE.Vector3(mid.ux * 2.2 + mid.uz * 0.8, 1.3 - mid.dh, mid.uz * 2.2 - mid.ux * 0.8)), p) });
      }
    }
    stats.floorColumns = cols; stats.curbsSkipped = curbs; stats.walkableSamples = walkable;
    if (!chosen.length) skipped.push("no areas given");
    if (skipped.length) stats.floorsSkipped = skipped;
  }
  lap("floors");
  /* ======== 5. flicker: overlapping surfaces of two objects in the same plane (z-fighting) ======== */
  // Two triangles from different objects, parallel, all three corners of one within
  // flickerGap of the other's plane, overlapping by at least flickerMinArea. The depth buffer can't tell which is in
  // front, so they trade places as the camera moves. Not reported: two one-sided faces never seen from the same side,
  // two solids pressed face to face, a solid standing on
  // a surface (a post's foot on a floor), the usual cures (polygon offset, no depth test, a stencil), and two of the same plain color.
  // Signs are left to the signs check (sign-flush).
  if (want("flicker")) {
    const D = new Float64Array(nT), LO = new Float32Array(nT), HI = new Float32Array(nT), PAD = 2 * O.flickerGap + 0.001;   // each one's plane, and its lowest and highest point
    for (let i = 0; i < nT; i++) { const j = i * 9; D[i] = N[i * 3] * T[j] + N[i * 3 + 1] * T[j + 1] + N[i * 3 + 2] * T[j + 2]; LO[i] = Math.min(T[j + 1], T[j + 4], T[j + 7]); HI[i] = Math.max(T[j + 1], T[j + 4], T[j + 7]) + PAD; }
    // the area where triangles i and k overlap, both projected onto i's plane (convex clipping)
    const overlap = (i, k) => {
      const nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2], ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
      const [u, w] = ax >= ay && ax >= az ? [1, 2] : ay >= az ? [0, 2] : [0, 1], scale = 1 / Math.max(ax, ay, az);   // drop the dominant axis
      const tri = (t) => { const j = t * 9; let p = [[T[j + u], T[j + w]], [T[j + 3 + u], T[j + 3 + w]], [T[j + 6 + u], T[j + 6 + w]]];
        const a2 = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[2][0] - p[0][0]) * (p[1][1] - p[0][1]); return a2 < 0 ? p.reverse() : p; };
      let poly = tri(k); const clip = tri(i);
      for (let e = 0; e < 3 && poly.length; e++) {
        const [px, py] = clip[e], [qx, qy] = clip[(e + 1) % 3], side = (x, y) => (qx - px) * (y - py) - (qy - py) * (x - px), out = [];
        for (let m = 0; m < poly.length; m++) {
          const A = poly[m], B = poly[(m + 1) % poly.length], sa = side(...A), sb = side(...B);
          if (sa >= 0) out.push(A);
          if ((sa >= 0) !== (sb >= 0)) { const t = sa / (sa - sb); out.push([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t]); }
        }
        poly = out;
      }
      let a = 0; for (let m = 0; m < poly.length; m++) { const A = poly[m], B = poly[(m + 1) % poly.length]; a += A[0] * B[1] - B[0] * A[1]; }
      return Math.abs(a) / 2 * scale;
    };
    // whether two objects' surfaces could visibly fight: not when either is drawn with a polygon offset, without a depth
    // test, or through a stencil (the usual cures), nor when both are the same plain color (a fight nobody can see)
    const matOf = (w) => { const o = owners[w].o; return Array.isArray(o.material) ? o.material[0] : o.material; };
    const cured = (m) => m.polygonOffset || m.depthTest === false || m.stencilWrite || (m.stencilFunc != null && m.stencilFunc !== THREE.AlwaysStencilFunc);
    const fights = (a, b) => { const A = matOf(a), B = matOf(b);
      if (cured(A) || cured(B)) return false;
      return !(A.color && B.color && !A.map && !B.map && !A.vertexColors && !B.vertexColors && A.color.getHex() === B.color.getHex()); };
    // which side of a plane an object's bulk lies on: +1 or -1 (it rests against the plane from that side), 0 (it crosses
    // it, or it's too big or instanced to say), and whether it's thin (a plane or a decal, under 2 cm through)
    const bulkCache = new Map();
    const bulk = (w, n, D) => {
      const { o, inst } = owners[w]; if (inst) return { side: 0, thin: false };
      let bb = bulkCache.get(w); if (!bb) { bb = new THREE.Box3().setFromObject(o); bulkCache.set(w, bb); }
      if (bb.getSize(new THREE.Vector3()).length() > 60) return { side: 0, thin: false };
      let lo = Infinity, hi = -Infinity;
      for (let c = 0; c < 8; c++) { const x = c & 1 ? bb.max.x : bb.min.x, y = c & 2 ? bb.max.y : bb.min.y, z = c & 4 ? bb.max.z : bb.min.z, d = n.x * x + n.y * y + n.z * z - D; lo = Math.min(lo, d); hi = Math.max(hi, d); }
      const g = 2 * O.flickerGap;
      return { side: lo > -g ? 1 : hi < g ? -1 : 0, thin: hi - lo < 0.02 };
    };
    // hidden: two solids pressed face to face (each one's bulk on its own side), or a solid standing on a surface (its foot
    // faces down, and nobody looks from underneath)
    const hidden = (i, k) => {
      const n = new THREE.Vector3(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]), A = bulk(TO[i], n, D[i]), B = bulk(TO[k], n, D[i]);
      if (A.side && B.side && A.side === -B.side && !A.thin && !B.thin) return true;
      return [A, B].some((X) => X.side && !X.thin && X.side * n.y > 0.7);
    };
    // confirmFlicker: render the spot from the issue's camera and from 1 cm off it, each four ways: as it is, with only
    // the first object, with only the second, and with neither. The overlap is where each object alone shows something
    // other than the background and the two differ. Each of its pixels in the real picture is closer to one object's
    // color or the other's; a stable pair shows (nearly) only one, a fighting pair a mix, in stripes or specks
    const confirmFlicker = (a, b, cm) => {
      const diff = (P, Q, q) => Math.abs(P[q] - Q[q]) + Math.abs(P[q + 1] - Q[q + 1]) + Math.abs(P[q + 2] - Q[q + 2]);
      const look = (from) => {
        const shot = () => render(from.toArray(), to.toArray()).data;
        const va = a.visible, vb = b.visible;
        const full = shot(); b.visible = false; const onlyA = shot(); a.visible = false; const none = shot(); b.visible = vb; const onlyB = shot(); a.visible = va;
        let n = 0, toA = 0;
        for (let q = 0; q < full.length; q += 4) {
          if (diff(onlyA, none, q) < 24 || diff(onlyB, none, q) < 24 || diff(onlyA, onlyB, q) < 24) continue;
          n++; if (diff(full, onlyA, q) < diff(full, onlyB, q)) toA++;
        }
        return { n, mixed: n ? Math.min(toA, n - toA) / n : 0 };
      };
      // (from the issue's own close-up camera and further back along the same line: flicker shows more with distance)
      const to = V(cm.to), dir = V(cm.from).sub(to).normalize(), runs = [];
      for (const dist of O.confirmDistances) {
        const f = to.clone().addScaledVector(dir, dist);
        runs.push({ dist, ...look(f) }, { dist, ...look(f.clone().add(new THREE.Vector3(0.01, 0.01, 0.01))) });
      }
      const best = runs.filter((r) => r.n >= 20).sort((p, q) => q.mixed - p.mixed)[0] || { n: 0, mixed: 0, dist: null };
      return { pixels: best.n, mixed: +best.mixed.toFixed(3), from: best.dist, flickers: best.n >= 20 && best.mixed >= O.confirmMix };
    };
    const pairs = new Map(), seen = new Set();
    const test = (i, k) => {
      const dot = N[i * 3] * N[k * 3] + N[i * 3 + 1] * N[k * 3 + 1] + N[i * 3 + 2] * N[k * 3 + 2];
      if (Math.abs(dot) < 0.999) return;
      const q = i * 9, r = k * 9;                             // (their bounds, apart in x or in z?)
      for (let c = 0; c < 3; c += 2) if (Math.min(T[q + c], T[q + c + 3], T[q + c + 6]) > Math.max(T[r + c], T[r + c + 3], T[r + c + 6]) + PAD || Math.min(T[r + c], T[r + c + 3], T[r + c + 6]) > Math.max(T[q + c], T[q + c + 3], T[q + c + 6]) + PAD) return;
      // a one-sided face is seen only from the side it faces: two that are never seen from the same side can't fight
      const seenFrom = (w, sgn) => { const m = matOf(w); return m.side === THREE.DoubleSide ? 3 : (m.side === THREE.BackSide ? -sgn : sgn) > 0 ? 1 : 2; };
      if (!(seenFrom(TO[i], 1) & seenFrom(TO[k], Math.sign(dot)))) return;
      const j = k * 9;
      for (let c = 0; c < 9; c += 3) if (Math.abs(N[i * 3] * T[j + c] + N[i * 3 + 1] * T[j + c + 1] + N[i * 3 + 2] * T[j + c + 2] - D[i]) > O.flickerGap) return;
      if (!fights(TO[i], TO[k])) return;
      const key = i < k ? i * nT + k : k * nT + i; if (seen.has(key)) return; seen.add(key);
      const a = overlap(i, k); if (a < 1e-6 || hidden(i, k)) return;
      const pk = TO[i] < TO[k] ? `${TO[i]}/${TO[k]}` : `${TO[k]}/${TO[i]}`, cur = pairs.get(pk) || { area: 0, best: 0, i, k };
      cur.area += a; if (a > cur.best) { cur.best = a; cur.i = i; cur.k = k; } pairs.set(pk, cur);
    };
    // the pairs worth testing in a list: sorted by height, each against those that start below its top. The first `small`
    // of the list are the cell's own triangles, the rest big ones (two big ones are left to their 32 m cell)
    const sweep = (list, small) => {
      const S = []; for (let a = 0; a < list.length; a++) if (owners[TO[list[a]]].sign < 0) S.push(a);
      S.sort((a, b) => LO[list[a]] - LO[list[b]] || a - b);
      for (let a = 0; a < S.length; a++) {
        const p = S[a], i = list[p], top = HI[i], own = TO[i];
        for (let b = a + 1; b < S.length; b++) {
          const q = S[b], k = list[q]; if (LO[k] > top) break;
          if (TO[k] === own || (p >= small && q >= small)) continue;
          if (p < q) test(i, k); else test(k, i);
        }
      }
    };
    for (const [key, list] of fine) sweep(list.concat(bigAt(Math.floor(key / 131072) - 65536, key % 131072 - 65536)), list.length);
    for (const list of big.values()) sweep(list, list.length);
    let tried = 0, kept = 0;
    for (const { area, i, k } of pairs.values()) {
      if (area < O.flickerMinArea) continue;
      const j = i * 9, p = new THREE.Vector3((T[j] + T[j + 3] + T[j + 6]) / 3, (T[j + 1] + T[j + 4] + T[j + 7]) / 3, (T[j + 2] + T[j + 5] + T[j + 8]) / 3);
      const n = new THREE.Vector3(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]), A = chosen.find((Q) => inArea(Q, p));
      const issue = { type: "flicker", area: A ? A.name : null, at: where(p), amount: +area.toFixed(3),
        what: `two objects overlap in the same plane (within ${(O.flickerGap * 1000).toFixed(0)} mm) over ${area >= 0.1 ? area.toFixed(2) + " m²" : (area * 1e4).toFixed(0) + " cm²"}: they flicker (z-fighting)`,
        objects: [describe(TO[i]), describe(TO[k])], cam: lookAt(p, n) };
      if (render && O.confirmFlicker) {
        tried++;
        const c = confirmFlicker(owners[TO[i]].o, owners[TO[k]].o, issue.cam);
        issue.confirm = c;
        if (!c.flickers) continue;
        kept++;
        issue.what += `; seen in pictures from ${c.from} m: ${(c.mixed * 100).toFixed(0)}% of the overlap shows the wrong surface`;
      }
      issues.push(issue);
    }
    if (render && O.confirmFlicker) { stats.flickerTried = tried; stats.flickerConfirmed = kept; }
    stats.flickerPairs = pairs.size;
  }

  lap("flicker");

  /* ======== 4. sky: every camera near the middle of each sky dome ======== */
  // A sky dome is meant to move with the camera. Left behind, the camera sees its far side from near the edge or from
  // outside it: a band or seam across the sky.
  if (want("sky")) {
    const cams = [], domes = [];
    scene.traverse((o) => { if (o.isCamera) cams.push(o.getWorldPosition(new THREE.Vector3())); });
    for (const v of O.viewpoints || []) cams.push(V(v));
    scene.traverseVisible((o) => {
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!o.isMesh || !m || m.side !== THREE.BackSide || !o.geometry) return;
      if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
      const sp = o.geometry.boundingSphere.clone().applyMatrix4(o.matrixWorld);
      if (sp.radius >= O.domeMin) domes.push({ o, sp });
    });
    for (const { o, sp } of domes) for (const c of cams) {
      const off = Math.hypot(c.x - sp.center.x, c.z - sp.center.z);   // (how far off its vertical axis: domes are often sunk)
      if (off <= sp.radius * O.domeOffCenter) continue;
      issues.push({ type: "sky-off-center", area: null, at: where(c), amount: +off.toFixed(1),
        what: `a camera is ${off.toFixed(0)} m from the middle of a ${sp.radius.toFixed(0)} m sky dome${off > sp.radius ? " (outside it)" : ""}; keep the dome centered on the camera`,
        objects: [`${o.name ? `"${o.name}" ` : ""}${(Array.isArray(o.material) ? o.material[0] : o.material).type.replace("Material", "")} sky dome`], cam: cam(c, c.clone().add(new THREE.Vector3(sp.center.x - c.x, 0, sp.center.z - c.z).setLength(100))) });
    }
    stats.skyDomes = domes.length;
  }
  /* ======== 5. tracks: nothing solid in the train's way, or too close beside it ======== */
  // Each path (a track, or any way that must stay open) is a line of points at rail height. Along it, two zones: the train's
  // outline (its loading gauge: nothing solid may be inside) and the clearance beside it (nothing solid but what is below
  // clearanceAbove, as a platform is). A mesh's triangles are cut to each zone, so a wall is found however big it is.
  const GAUGES = { "aar-c": [3.25, 4.72], "aar-f": [3.25, 5.18], "aar-h": [3.25, 6.17] };   // m: width, height above the rail
  const checkPaths = (paths, skipObject, name) => {
    const segs = [], grid = new Map(), C = 16, gk = (x, z) => (x + 65536) * 131072 + (z + 65536);
    const PT = (p) => (Array.isArray(p) ? p : [p.x, p.y, p.z, p.lean]);
    const PATHS = paths.map((P, pi) => {
      const g = typeof P.gauge === "object" ? [P.gauge.width, P.gauge.height] : GAUGES[P.gauge || "aar-c"];
      if (!g) throw new Error(`path "${P.name}": no gauge "${P.gauge}" (${Object.keys(GAUGES).join(", ")}, or { width, height })`);
      const Q = { name: P.name || `path ${pi + 1}`, half: g[0] / 2, low: (P.lowWidth ?? g[0]) / 2, top: g[1], bottom: P.bottom ?? 0.25, side: Math.max(P.clearance ?? 2.44, g[0] / 2), above: P.clearanceAbove ?? 1.3, ignore: P.ignore, hits: [] };
      let s = 0; const pts = P.points.map(PT);
      for (let i = 0; i + 1 < pts.length; i++) {
        const [ax, ay, az, al = 0] = pts[i], [bx, by, bz, bl = 0] = pts[i + 1], len = Math.hypot(bx - ax, bz - az); if (len < 1e-6) continue;
        // a canted track's zones lean with it (radians, its right-hand rail up): the box round them grows by as much
        const lean = (al + bl) / 2, grow = Math.abs(Math.sin(lean)), out = Q.side + grow * Q.top, rise = grow * Q.side;
        const x0 = Math.min(ax, bx) - out, x1 = Math.max(ax, bx) + out, z0 = Math.min(az, bz) - out, z1 = Math.max(az, bz) + out, k = segs.length;
        segs.push({ Q, ax, ay, az, ux: (bx - ax) / len, uz: (bz - az) / len, up: (by - ay) / len, len, s0: s, cl: Math.cos(lean), sl: Math.sin(lean), x0, x1, z0, z1, y0: Math.min(ay, by) + Q.bottom - rise, y1: Math.max(ay, by) + Q.top + rise });
        for (let x = Math.floor(x0 / C); x <= Math.floor(x1 / C); x++) for (let z = Math.floor(z0 / C); z <= Math.floor(z1 / C); z++) { const q = gk(x, z); if (!grid.has(q)) grid.set(q, []); grid.get(q).push(k); }
        s += len;
      }
      return Q;
    });
    const seenSeg = new Int32Array(segs.length); let stampS = 0;
    // the segments a box touches
    const segsIn = (x0, y0, z0, x1, y1, z1) => {
      stampS++; const out = [], add = (k) => { if (seenSeg[k] === stampS) return; seenSeg[k] = stampS; const S = segs[k]; if (S.x0 <= x1 && S.x1 >= x0 && S.z0 <= z1 && S.z1 >= z0 && S.y0 <= y1 && S.y1 >= y0) out.push(k); };
      const a = Math.floor(x0 / C), b = Math.floor(x1 / C), c = Math.floor(z0 / C), d = Math.floor(z1 / C);
      if ((b - a + 1) * (d - c + 1) > 400) for (let k = 0; k < segs.length; k++) add(k);
      else for (let x = a; x <= b; x++) for (let z = c; z <= d; z++) for (const k of grid.get(gk(x, z)) || []) add(k);
      return out;
    };
    // a triangle in a segment's own frame (along, across, up from the rail), cut to a zone: the cut piece's points
    const cut = (tri, lo, hi) => {
      let poly = tri;
      for (let ax = 0; ax < 3 && poly.length; ax++) for (const sg of [1, -1]) {
        const lim = sg > 0 ? lo[ax] : -hi[ax], out = [];
        for (let m = 0; m < poly.length; m++) {
          const A = poly[m], B = poly[(m + 1) % poly.length], a = sg * A[ax] - lim, b = sg * B[ax] - lim;
          if (a >= 0) out.push(A);
          if ((a >= 0) !== (b >= 0)) { const t = a / (a - b); out.push([0, 1, 2].map((c) => A[c] + (B[c] - A[c]) * t)); }
        }
        poly = out;
      }
      return poly;
    };
    const bx = new THREE.Box3(), mw = new THREE.Matrix4(), im = new THREE.Matrix4();
    const scan = (o, mat) => {
      bx.copy(o.geometry.boundingBox).applyMatrix4(mat);
      if (!segsIn(bx.min.x, bx.min.y, bx.min.z, bx.max.x, bx.max.y, bx.max.z).length) return;
      const g = o.geometry, P = g.attributes.position, n = P.count, W = new Float64Array(n * 3), v = new THREE.Vector3();
      for (let i = 0; i < n; i++) { v.fromBufferAttribute(P, i).applyMatrix4(mat); W[i * 3] = v.x; W[i * 3 + 1] = v.y; W[i * 3 + 2] = v.z; }
      const I = g.index ? g.index.array : null, all = I ? I.length : n, st = g.drawRange?.start || 0, en = Math.min(all, st + (g.drawRange && isFinite(g.drawRange.count) ? g.drawRange.count : all));
      for (let t = st; t + 2 < en; t += 3) {
        const V3 = [0, 1, 2].map((c) => { const q = (I ? I[t + c] : t + c) * 3; return [W[q], W[q + 1], W[q + 2]]; }), mn = (c) => Math.min(V3[0][c], V3[1][c], V3[2][c]), mx = (c) => Math.max(V3[0][c], V3[1][c], V3[2][c]);
        for (const k of segsIn(mn(0), mn(1), mn(2), mx(0), mx(1), mx(2))) {
          const S = segs[k], Q = S.Q; if (Q.ignore && Q.ignore(o)) continue;
          const L = V3.map(([x, y, z]) => { const dx = x - S.ax, dz = z - S.az, s = dx * S.ux + dz * S.uz; const u = dz * S.ux - dx * S.uz, h = y - S.ay - S.up * s; return [s, u * S.cl + h * S.sl, h * S.cl - u * S.sl]; });
          const zones = [[true, -Q.low, Q.low, Q.bottom, Math.min(Q.above, Q.top)], [true, -Q.half, Q.half, Q.above, Q.top], [false, Q.half, Q.side, Q.above, Q.top], [false, -Q.side, -Q.half, Q.above, Q.top]];
          for (const [inside, l0, l1, b, t1] of zones) {
            const poly = cut(L, [0, l0, b], [S.len, l1, t1]); if (!poly.length) continue;
            const ss = poly.map((p) => p[0]), uu = poly.map((p) => Math.abs(p[1])), a = poly.reduce((q, p) => [q[0] + p[0] / poly.length, q[1] + p[1] / poly.length, q[2] + p[2] / poly.length], [0, 0, 0]), m = [a[0], a[1] * S.cl - a[2] * S.sl, a[2] * S.cl + a[1] * S.sl];
            const crosses = inside && Math.min(...poly.map((p) => p[1])) <= 0 && Math.max(...poly.map((p) => p[1])) >= 0;
            Q.hits.push({ inside, s0: S.s0 + Math.min(...ss), s1: S.s0 + Math.max(...ss), near: crosses ? 0 : Math.min(...uu), o,
              p: [S.ax + S.ux * m[0] - S.uz * m[1], S.ay + S.up * m[0] + m[2], S.az + S.uz * m[0] + S.ux * m[1]], dir: [S.ux, S.uz], rail: S.ay + S.up * m[0] });
          }
        }
      }
    };
    scene.traverseVisible((o) => {
      if (!o.isMesh || !o.layers.isEnabled(0) || !o.geometry?.attributes?.position || skipObject(o)) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      if (o.isInstancedMesh) for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, im); scan(o, mw.multiplyMatrices(o.matrixWorld, im)); }
      else scan(o, o.matrixWorld);
    });
    // hits within 1 m of each other along a path are one obstruction, with everything it is made of
    const found = [];
    for (const Q of PATHS) for (const inside of [true, false]) {
      let cur = null;
      for (const h of Q.hits.filter((q) => q.inside === inside).sort((a, b) => a.s0 - b.s0)) {
        if (!cur || h.s0 > cur.s1 + 1) found.push(cur = { path: Q.name, inside, side: Q.side, s0: h.s0, s1: h.s1, near: h.near, objects: new Set(), p: h.p, dir: h.dir, rail: h.rail });
        if (h.near < cur.near) { cur.near = h.near; cur.p = h.p; cur.dir = h.dir; cur.rail = h.rail; }
        cur.s1 = Math.max(cur.s1, h.s1); cur.objects.add(h.o);
      }
    }
    // (what stands in the train's outline is reported once, not again for the part of it in the clearance beside)
    return found.filter((f) => f.inside || !found.some((q) => q.inside && q.path === f.path && q.s0 <= f.s1 + 1 && q.s1 >= f.s0 - 1)).map((f) => ({ ...f, objects: [...new Set([...f.objects].map(name))],
      type: f.inside ? "track-blocked" : "track-too-close", amount: +(f.inside ? f.s1 - f.s0 : f.near).toFixed(2),
      what: f.inside ? `something solid stands in the train's way on ${f.path}, along ${Math.max(f.s1 - f.s0, 0.01).toFixed(2)} m of it`
        : `something solid is ${f.near.toFixed(2)} m from the middle of ${f.path} (at least ${f.side.toFixed(2)} m is needed), along ${Math.max(f.s1 - f.s0, 0.01).toFixed(2)} m of it`,
      from: [f.p[0] - f.dir[0] * 14 - f.dir[1] * 5, f.rail + 7, f.p[2] - f.dir[1] * 14 + f.dir[0] * 5] }));
  };
  if (want("tracks") && paths.length) {
    const t1 = now(), solid = (o) => { const m = Array.isArray(o.material) ? o.material[0] : o.material; return !skipMat(m); };
    const label1 = (o) => { const i = owners.findIndex((w) => w.o === o); return i < 0 ? o.name || o.type : describe(i); };
    const byName = O.area && paths.filter((P) => match({ name: P.name || "" }));
    for (const f of checkPaths(byName && byName.length ? byName : paths, (o) => excluded.has(o) || !solid(o), label1)) {
      const p = V(f.p), A = areaOf(p); if (O.area && !(byName && byName.length) && !chosen.includes(A)) continue;
      issues.push({ type: f.type, area: A ? A.name : null, at: where(p), amount: f.amount, what: f.what, objects: f.objects.slice(0, 8), cam: cam(V(f.from), p) });
    }
    stats.paths = paths.length; stats.tracksSeconds = +((now() - t1) / 1000).toFixed(1);
  }
  stats.checkSeconds = +((now() - t0) / 1000).toFixed(1);
  return { issues, stats };
}
