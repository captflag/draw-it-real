// The 3D side: renderer, lighting from the real room, turning strokes into toy meshes, and posing them each frame.
import * as THREE from 'three';
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';
import { COLOURS, poisson, weld, smooth, findWheels, findDetails, isClosed, makeBody } from './core.js';

export const video = document.getElementById('cam');
/** Shared facts about the picture: size in CSS pixels, sharpness, and what the camera is doing. */
export const view = { W: 0, H: 0, quality: Math.min(devicePixelRatio || 1, 2), mirrored: false, live: false };
const pause = () => new Promise(r => setTimeout(r));   // lets a frame through, so the camera never freezes during heavy work

// ---------- scene: 1 world unit = 1 screen pixel, origin at screen centre ----------
export const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('gl'), antialias: true, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.NeutralToneMapping;      // keeps toy colours saturated
const scene = new THREE.Scene();
const sun = new THREE.DirectionalLight(0xffffff, 1.0);
sun.position.set(-1, 1.3, 1.2);
scene.add(sun, new THREE.HemisphereLight(0xffffff, 0x8a80a8, 0.35));   // a floor of soft light, so a dark room never turns the toys murky

// What is behind the toys: the camera picture once it runs, a grape gradient until then.
const backdrop = (() => {
  const c = document.createElement('canvas');
  c.width = 2; c.height = 256;
  const g = c.getContext('2d'), grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#3a2a7a'); grad.addColorStop(1, '#1a1338');
  g.fillStyle = grad; g.fillRect(0, 0, 2, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
})();
const camTex = new THREE.VideoTexture(video);
camTex.colorSpace = THREE.SRGBColorSpace;
scene.background = backdrop;                          // in the scene (not behind the canvas) so glass can bend it

// Reflections and ambient light come from the real room: the camera picture wrapped around the toys,
// plus three soft "windows" that give glossy highlights. Re-baked about once a second while the camera runs.
const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene();
const room = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), new THREE.MeshBasicMaterial({ map: backdrop, side: THREE.BackSide }));
room.material.color.setScalar(2.6);                   // the gradient is dark; the camera picture gets 1.25
envScene.add(room);
for (const [x, y, z, size, power] of [[-1, 1.3, 1.2, 24, 13], [1.4, 0.3, 0.7, 20, 2.5], [0.2, 1, -0.7, 30, 2]]) {
  const p = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ color: new THREE.Color(power, power, power), side: THREE.DoubleSide }));
  p.position.set(x, y, z).setLength(40);
  p.lookAt(0, 0, 0);
  envScene.add(p);
}
let envTarget = null, envAge = Infinity;
/** Call every frame. Re-bakes the room lighting when it is due. */
export function tickEnv(dt) {
  envAge += dt;
  if (envAge !== Infinity && envAge <= (view.live ? 1 : Infinity)) return;
  const next = pmrem.fromScene(envScene, 0.03, 0.1, 100);
  scene.environment = next.texture;
  envTarget?.dispose();
  envTarget = next;
  envAge = 0;
}
/** Switch what is behind and around the toys: the camera picture, or the gradient. */
export function showCamera(on) {
  view.live = on;
  scene.background = room.material.map = on ? camTex : backdrop;
  room.material.color.setScalar(on ? 1.25 : 2.6);
  room.material.needsUpdate = true;
  envAge = Infinity;
  fitBackdrop();
}

const FOV = 30;
export const camera = new THREE.PerspectiveCamera(FOV, 1, 10, 10000);
export function resize() {
  const box = renderer.domElement.getBoundingClientRect();   // the canvas as it is really laid out: finger positions are measured against this
  view.W = Math.round(box.width) || innerWidth; view.H = Math.round(box.height) || innerHeight;
  renderer.setPixelRatio(view.quality);
  renderer.setSize(view.W, view.H, false);
  camera.aspect = view.W / view.H;
  camera.position.z = view.H / 2 / Math.tan(FOV * Math.PI / 360);
  camera.far = camera.position.z * 3;
  camera.updateProjectionMatrix();
  fitBackdrop();
}
/** Crop the camera picture to fill the screen (like CSS object-fit: cover) and mirror selfie cameras. */
export function fitBackdrop() {
  if (!video.videoWidth) return;
  const va = video.videoWidth / video.videoHeight, sa = view.W / view.H;
  const rx = sa < va ? sa / va : 1, ry = sa < va ? 1 : va / sa;
  camTex.repeat.set(view.mirrored ? -rx : rx, ry);
  camTex.offset.set(view.mirrored ? (1 + rx) / 2 : (1 - rx) / 2, (1 - ry) / 2);
}
video.addEventListener('resize', fitBackdrop);        // camera changed size (phone rotated, camera switched)
export const render = () => renderer.render(scene, camera);
// the graphics chip can be taken away (phone under memory pressure) and handed back: re-bake the lighting when it returns
renderer.domElement.addEventListener('webglcontextlost', e => e.preventDefault());
renderer.domElement.addEventListener('webglcontextrestored', () => { envAge = Infinity; });

// ---------- looks ----------
const WHITE = new THREE.Color(1, 1, 1);
const LOOKS = {
  Plastic: c => ({ color: c, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.08 }),
  Clay:    c => ({ color: c, roughness: 1 }),
  Metal:   c => ({ color: c, metalness: 1, roughness: 0.14 }),
  // glass and jelly are tinted by a paler version of the colour: at full strength a toy this thick goes nearly black
  Glass:   c => ({ color: 0xffffff, roughness: 0.02, transmission: 1, thickness: 110, ior: 1.45, attenuationColor: c.clone().lerp(WHITE, 0.55), attenuationDistance: 200 }),
  Jelly:   c => ({ color: c.clone().lerp(WHITE, 0.3), roughness: 0.4, transmission: 0.85, thickness: 160, ior: 1.33, attenuationColor: c.clone().lerp(WHITE, 0.2), attenuationDistance: 130, clearcoat: 1 }),
};
const PALE = { Glass: 0.5, Jelly: 0.25 };             // how far a painted-on colour map is faded for the see-through looks
/** With a colour map (several ink colours in one toy) the map carries the colour and the material stays white. */
function makeMaterial(lookName, c, map) {
  const m = new THREE.MeshPhysicalMaterial(LOOKS[lookName](new THREE.Color(map ? '#ffffff' : c)));
  if (map) m.map = map;
  return m;
}

// ---------- drawing -> 3D mesh ----------
const G = 96;                                        // grid cells per side (and per depth)
const cubes = new MarchingCubes(G, new THREE.MeshBasicMaterial(), false, false, 300000);  // used as a mesh builder only, never shown

function paint(g, strokes, size, inkOf) {
  for (const s of strokes) {
    if (inkOf) g.fillStyle = g.strokeStyle = inkOf(s);
    g.beginPath();
    s.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]));
    if (isClosed(s, size)) { g.closePath(); g.fill(); }   // ends meet: a closed shape
    g.stroke();
  }
}
/** A shade of the colour that shows up against it: darker, or lighter when the colour is already dark. */
function marking(hex) {
  const c = new THREE.Color(hex), dark = 0.3 * c.r + 0.6 * c.g + 0.1 * c.b < 0.08;
  return '#' + c.lerp(new THREE.Color(dark ? 0xffffff : 0x000000), dark ? 0.6 : 0.62).getHexString();
}

/**
 * Inflate the drawn strokes like a balloon: a closed, smooth 3D mesh, a shadow of the right shape, and
 * (when the strokes use several ink colours) a colour map painted from the drawing itself.
 * Works in short slices with pauses between them, so the picture keeps moving while it builds.
 */
export async function inflate(strokes, pale = 0) {
  strokes = strokes.filter(s => s.length > 1);       // a stray tap is not a drawing
  if (!strokes.length) return null;
  const pts = strokes.flat();
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const size = Math.max(x1 - x0, y1 - y0);
  if (size < 30) return null;
  const lineW = Math.max(16, size * 0.06);           // open lines become tubes this thick
  const cell = (size + lineW) / (G - 10);            // screen pixels per grid cell
  const ox = (x0 + x1) / 2 - G * cell / 2, oy = (y0 + y1) / 2 - G * cell / 2;

  // 1. silhouette on a small canvas, then its thickness everywhere (see core.poisson)
  const c = document.createElement('canvas');
  c.width = c.height = G;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.setTransform(1 / cell, 0, 0, 1 / cell, -ox / cell, -oy / cell);
  g.lineWidth = lineW; g.lineJoin = g.lineCap = 'round'; g.fillStyle = g.strokeStyle = '#fff';
  paint(g, strokes, size, null);
  const rgba = g.getImageData(0, 0, G, G).data, cover = new Uint8Array(G * G);
  for (let i = 0; i < cover.length; i++) cover[i] = rgba[i * 4 + 3];
  const P = poisson(cover, G);
  await pause();

  // 2. surface where depth^2 == P, front and back, polygonised by marching cubes
  cubes.reset();
  for (let k = 0; k < G; k++) {
    const z = k - G / 2;
    for (let j = 0; j < G; j++)
      for (let i = 0; i < G; i++)
        cubes.field[i + j * G + k * G * G] = P[i + (G - 1 - j) * G] - z * z;
  }
  cubes.isolation = 0.3;
  cubes.update();
  const n = cubes.geometry.drawRange.count;
  if (!n) return null;
  const soup = cubes.geometry.attributes.position.array.slice(0, n * 3);   // copy now: the builder is reused for the next toy
  await pause();

  // 3. weld the triangle soup into one skin, then iron out the grid's staircase
  const { pos, index } = weld(soup);
  await pause();
  await smooth(pos, index, 12, pause);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));

  // 4. several ink colours, or details drawn inside a shape (eyes, a smile): paint the drawing onto the toy,
  //    projected straight through it. A detail in the same ink as the shape under it would be invisible, so it
  //    is painted as a darker marking.
  let map = null;
  const details = findDetails(strokes);
  const inkOf = s => details.has(s) && details.get(s).col === s.col ? marking(s.col) : s.col;
  if (details.size || new Set(strokes.map(s => s.col)).size > 1) {
    const uv = new Float32Array(pos.length / 3 * 2);
    for (let v = 0; v < uv.length / 2; v++) {        // mesh lives in a -1..1 box; half a cell of offset between grid and canvas
      uv[v * 2] = pos[v * 3] / 2 + 0.5 + 0.5 / G;
      uv[v * 2 + 1] = pos[v * 3 + 1] / 2 + 0.5 + 0.5 / G;
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const CM = 512, k = CM / G / cell, mc = document.createElement('canvas');
    mc.width = mc.height = CM;
    const mg = mc.getContext('2d');
    mg.fillStyle = strokes[0].col; mg.fillRect(0, 0, CM, CM);
    mg.setTransform(k, 0, 0, k, -ox * k, -oy * k);
    mg.lineJoin = mg.lineCap = 'round';
    mg.lineWidth = lineW + 3 * cell; paint(mg, strokes.filter(s => !details.has(s)), size, inkOf);   // slightly fat first, so the rim of the toy is covered
    mg.lineWidth = lineW; paint(mg, strokes.filter(s => !details.has(s)), size, inkOf);
    mg.lineWidth = Math.max(6, lineW * 0.55); paint(mg, [...details.keys()], size, inkOf);   // details last, as finer lines, so they sit on top
    if (pale) { mg.setTransform(1, 0, 0, 1, 0, 0); mg.fillStyle = `rgba(255,255,255,${pale})`; mg.fillRect(0, 0, CM, CM); }
    map = new THREE.CanvasTexture(mc);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
  }

  const scale = G * cell / 2;
  geo.scale(scale, scale, scale);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  const box = geo.boundingBox, midX = (box.min.x + box.max.x) / 2, feet = box.min.y;
  geo.translate(-midX, -feet, 0);                    // pivot at the "feet", measured on the real mesh

  // 5. shadow: the footprint seen from above (how deep the thing is at each x), blurred soft
  let shade = new Float32Array(G * G);
  for (let i = 0; i < G; i++) {
    let m = 0;
    for (let j = 0; j < G; j++) m = Math.max(m, P[i + j * G]);
    const d = Math.sqrt(m);
    for (let j = Math.ceil(G / 2 - d); d > 0.5 && j < G / 2 + d; j++) shade[j * G + i] = 1;
  }
  for (const stride of [1, G, 1, G]) {                // box blur, across then down, twice: close to a Gaussian
    const next = new Float32Array(G * G), R = 5;
    for (let i = 0; i < G * G; i++) {
      let sum = 0;
      for (let k = -R; k <= R; k++) { const j = i + k * stride; if (j >= 0 && j < G * G) sum += shade[j]; }
      next[i] = sum / (2 * R + 1);
    }
    shade = next;
  }
  const soft = document.createElement('canvas');
  soft.width = soft.height = G;
  const pixels = new ImageData(G, G);
  for (let i = 0; i < G * G; i++) {                   // fade to nothing at the border, so the square it is drawn on never shows
    const x = i % G, y = (i - x) / G, rim = Math.min(x, y, G - 1 - x, G - 1 - y);
    pixels.data[i * 4 + 3] = shade[i] * 255 * Math.min(1, rim / 6);
  }
  soft.getContext('2d').putImageData(pixels, 0, 0);
  return { geo, map, shadowMap: new THREE.CanvasTexture(soft), extent: G * cell, w: box.max.x - box.min.x, h: box.max.y - box.min.y,
    depth: box.max.z, x: (x0 + x1) / 2 + midX, ground: (y0 + y1) / 2 - feet };
}

function makeWheel(r, c) {
  const wheel = new THREE.Group();
  const tyre = new THREE.Mesh(new THREE.TorusGeometry(r * 0.7, r * 0.3, 14, 30), new THREE.MeshPhysicalMaterial({ color: 0x1c1c20, roughness: 0.85 }));
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.44, r * 0.44, r * 0.66, 6),      // six-sided, so you can see it turn
    new THREE.MeshPhysicalMaterial({ color: new THREE.Color(c).lerp(WHITE, 0.75), metalness: 0.35, roughness: 0.25, flatShading: true }));   // pale hubcap, whatever the tyre ink
  hub.rotation.x = Math.PI / 2;
  wheel.add(tyre, hub);
  return wheel;
}

// ---------- toys ----------
export const MAX_THINGS = 5;
const SHADOW_Z = -460;
export const things = [];
let born = 0, queue = Promise.resolve();

/**
 * Turn strokes (arrays of [x, y] with .c = ink colour) into a toy on screen. Builds are queued, because they
 * share one mesh builder. Resolves to the toy, or null when the drawing is too small.
 */
export function addThing(strokes, lookName) {
  return queue = queue.then(() => build(strokes, lookName)).catch(err => { console.error(err); return null; });
}
async function build(strokes, lookName) {
  strokes = strokes.filter(s => s.length > 1);
  if (!strokes.length) return null;
  const lucky = COLOURS[Math.floor(Math.random() * 6)];
  for (const s of strokes) s.col = COLOURS.includes(s.c) ? s.c : lucky;      // "surprise" ink: one random colour per toy
  let wheels = findWheels(strokes);
  let built = await inflate(wheels ? strokes.filter(s => !wheels.some(w => w.s === s)) : strokes, PALE[lookName]);
  if (!built && wheels) { wheels = null; built = await inflate(strokes, PALE[lookName]); }   // body too small to stand alone
  if (!built) return null;

  const c = (wheels ? strokes.find(s => !wheels.some(w => w.s === s)) : strokes[0]).col;
  let left = built.x - built.w / 2, right = built.x + built.w / 2, ground = built.ground;
  for (const w of wheels || []) { left = Math.min(left, w.cx - w.r); right = Math.max(right, w.cx + w.r); ground = Math.max(ground, w.cy + w.r); }
  const x = (left + right) / 2;
  const t = Object.assign(makeBody({ x, floor: ground, w: right - left, h: ground - (built.ground - built.h), vehicle: !!wheels,
    lane: (born++ % MAX_THINGS - 2) * 130 }),         // own depth lane: things pass in front of each other, not through
    { lookName, c, strokes, colours: new Set(strokes.map(s => s.col)).size, wheels: [], shadowMap: built.shadowMap });
  t.root = new THREE.Group();                        // origin = the toy's feet
  t.body = new THREE.Mesh(built.geo, makeMaterial(lookName, c, built.map));
  t.bodyY = ground - built.ground;
  t.body.position.set(built.x - x, t.bodyY, 0);
  t.root.add(t.body);
  for (const w of wheels || [])
    for (const side of [-1, 1]) {                    // the drawn wheel on the near side, its twin on the far side
      const node = makeWheel(w.r, w.s.col);
      node.position.set(w.cx - x, ground - w.cy, side * (built.depth * 0.75 + w.r * 0.3));
      t.root.add(node);
      t.wheels.push({ node, r: w.r });
    }
  t.root.traverse(o => { o.userData.thing = t; });
  t.shadow = new THREE.Group();
  t.shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(built.extent, built.extent),
    new THREE.MeshBasicMaterial({ map: t.shadowMap, transparent: true, depthWrite: false }));
  t.shadowOffset = built.x - x;
  t.shadow.add(t.shadowPlane);
  scene.add(t.shadow, t.root);
  things.push(t);
  while (things.length > MAX_THINGS) removeThing(things[0]);
  return t;
}
export function removeThing(t) {
  const i = things.indexOf(t);
  if (i >= 0) things.splice(i, 1);
  scene.remove(t.root, t.shadow);
  t.root.traverse(o => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); });
  t.shadowMap.dispose(); t.shadowPlane.geometry.dispose(); t.shadowPlane.material.dispose();
}

/** Put a toy's meshes where its physics state says (call after core.stepPhysics). */
export function pose(t) {
  const { W, H } = view;
  const airborne = !t.held && t.z > 0;
  const grow = Math.min(1, t.age / 0.5);             // the flat sketch inflates over half a second
  const stretch = t.vehicle ? 0 : t.s + (airborne ? 0.1 * Math.min(1.5, Math.abs(t.vz) / t.jump) : 0);
  const yaw = Math.sin(t.age * 1.3) * (t.vehicle ? 0.24 : 0.6) * grow + t.spin;   // slow turn, so you see it is solid
  const f = 1 - t.lane / camera.position.z;          // cancel perspective, so a thing stays where and as big as it was drawn
  t.root.position.set((t.x - W / 2) * f, (H / 2 - t.ground + t.z) * f, t.lane);
  t.root.rotation.set(0, yaw, t.tilt);
  t.root.scale.set((1 - stretch) * f, (1 + stretch) * f, (0.05 + 0.95 * grow) * f);
  if (t.vehicle) {
    t.body.position.y = t.bodyY + t.s * t.h * 0.3;   // suspension: the body bobs, the wheels stay down
    for (const w of t.wheels) w.node.rotation.z = -t.roll / w.r;
  }
  const k = 1 / (1 + t.z / 160), fs = 1 - SHADOW_Z / camera.position.z;   // higher up -> smaller, fainter shadow
  t.shadow.position.set((t.x - W / 2) * fs, (H / 2 - t.ground) * fs, SHADOW_Z);
  t.shadow.scale.set(fs * k, fs * k * 0.3, 1);       // 0.3: the floor is seen at a shallow angle
  t.shadowPlane.position.x = t.shadowOffset * Math.cos(yaw);
  t.shadowPlane.rotation.z = yaw;
  t.shadowPlane.material.opacity = 0.45 * k * grow;
}

const ray = new THREE.Raycaster();
/** The toy under a screen point, if any. */
export function thingAt(x, y) {
  ray.setFromCamera(new THREE.Vector2(x / view.W * 2 - 1, 1 - y / view.H * 2), camera);
  return ray.intersectObjects(things.map(t => t.root), true)[0]?.object.userData.thing;
}
