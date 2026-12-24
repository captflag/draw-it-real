// Draw it real — draw on the camera picture, the drawing inflates into a 3D toy you can grab, throw and film.
// Test hooks (no phone needed):  ?demo     skips the start screen, runs the self-check, spawns sample toys
//                                ?fakecam  feeds a moving test pattern in place of a real camera
//                                ?sw       turns on the offline cache on localhost too
import * as THREE from 'three';
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const demo = params.has('demo'), fakecam = params.has('fakecam');
const video = $('cam'), ink = $('ink'), ctx = ink.getContext('2d');
const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const pause = () => new Promise(r => setTimeout(r));   // lets a frame through, so the camera never freezes during heavy work
const store = {                                       // remembered choices; private browsing may refuse storage
  get(k) { try { return localStorage.getItem('draw-it-real.' + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('draw-it-real.' + k, v); } catch { /* fine without */ } },
};

let toastTimer;
function say(text, ms = 3500) {                       // ms = 0 keeps the message up until the next one
  clearTimeout(toastTimer);
  if (text) $('toast').textContent = text;
  $('toast').classList.toggle('show', !!text);
  if (text && ms) toastTimer = setTimeout(() => $('toast').classList.remove('show'), ms);
}

// ---------- 3D scene: 1 world unit = 1 screen pixel, origin at screen centre ----------
const renderer = new THREE.WebGLRenderer({ canvas: $('gl'), antialias: true, powerPreference: 'high-performance' });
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
room.material.color.setScalar(2.6);                   // the gradient is dark; the camera picture gets 1.25 (see startCamera)
envScene.add(room);
for (const [x, y, z, size, power] of [[-1, 1.3, 1.2, 24, 13], [1.4, 0.3, 0.7, 20, 2.5], [0.2, 1, -0.7, 30, 2]]) {
  const p = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ color: new THREE.Color(power, power, power), side: THREE.DoubleSide }));
  p.position.set(x, y, z).setLength(40);
  p.lookAt(0, 0, 0);
  envScene.add(p);
}
let envTarget = null, envAge = Infinity, live = false; // live = camera picture is running
function refreshEnv() {
  const next = pmrem.fromScene(envScene, 0.03, 0.1, 100);
  scene.environment = next.texture;
  envTarget?.dispose();
  envTarget = next;
  envAge = 0;
}

const FOV = 30, camera = new THREE.PerspectiveCamera(FOV, 1, 10, 10000);
let W = 0, H = 0, quality = Math.min(devicePixelRatio || 1, 2), inkDirty = true, mirrored = false;
function resize() {
  W = innerWidth; H = innerHeight;
  renderer.setPixelRatio(quality);
  renderer.setSize(W, H, false);
  camera.aspect = W / H;
  camera.position.z = H / 2 / Math.tan(FOV * Math.PI / 360);
  camera.far = camera.position.z * 3;
  camera.updateProjectionMatrix();
  const dpr = Math.min(devicePixelRatio || 1, 2);
  ink.width = W * dpr; ink.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  inkDirty = true;
  fitBackdrop();
}
/** Crop the camera picture to fill the screen (like CSS object-fit: cover) and mirror selfie cameras. */
function fitBackdrop() {
  if (!video.videoWidth) return;
  const va = video.videoWidth / video.videoHeight, sa = W / H;
  const rx = sa < va ? sa / va : 1, ry = sa < va ? 1 : va / sa;
  camTex.repeat.set(mirrored ? -rx : rx, ry);
  camTex.offset.set(mirrored ? (1 + rx) / 2 : (1 - rx) / 2, (1 - ry) / 2);
}
addEventListener('resize', resize);
video.addEventListener('resize', fitBackdrop);        // camera changed size (phone rotated, camera switched)
resize();

// ---------- looks and colours ----------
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
const COLOURS = ['#ff4d3d', '#ffc928', '#23c58a', '#2aa8ff', '#8b5cf6', '#ff5fa8', '#f4f1ea', '#23252b'];
const SURPRISE = 'conic-gradient(#ff4d3d, #ffc928, #23c58a, #2aa8ff, #8b5cf6, #ff5fa8, #ff4d3d)';
let look = LOOKS[store.get('look')] ? store.get('look') : 'Plastic';
let colour = COLOURS.includes(store.get('colour')) ? store.get('colour') : 'surprise';   // the ink colour for new strokes
/** With a colour map (several ink colours in one toy) the map carries the colour and the material stays white. */
function makeMaterial(lookName, c, map) {
  const m = new THREE.MeshPhysicalMaterial(LOOKS[lookName](new THREE.Color(map ? '#ffffff' : c)));
  if (map) m.map = map;
  return m;
}

// ---------- drawing -> 3D mesh ----------
const G = 96;                                        // grid cells per side (and per depth)
const cubes = new MarchingCubes(G, new THREE.MeshBasicMaterial(), false, false, 300000);  // used as a mesh builder only, never shown

function paint(g, strokes, size, inColour) {
  for (const s of strokes) {
    if (inColour) g.fillStyle = g.strokeStyle = s.col;
    g.beginPath();
    s.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]));
    const a = s[0], b = s[s.length - 1];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.25 * size) { g.closePath(); g.fill(); }  // ends meet: a closed shape
    g.stroke();
  }
}

/**
 * Inflate the drawn strokes like a balloon: a closed, smooth 3D mesh, a shadow of the right shape, and
 * (when the strokes use several ink colours) a colour map painted from the drawing itself.
 * Works in short slices with pauses between them, so the picture keeps moving while it builds.
 */
async function inflate(strokes, pale = 0) {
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

  // 1. silhouette on a small canvas
  const c = document.createElement('canvas');
  c.width = c.height = G;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.setTransform(1 / cell, 0, 0, 1 / cell, -ox / cell, -oy / cell);
  g.lineWidth = lineW; g.lineJoin = g.lineCap = 'round'; g.fillStyle = g.strokeStyle = '#fff';
  paint(g, strokes, size, false);
  const alpha = g.getImageData(0, 0, G, G).data;

  // 2. Poisson solve inside the silhouette: P = (half-thickness)^2, so a circle becomes a true sphere.
  //    Partly covered edge cells count partly, which keeps the outline smooth.
  let P = new Float32Array(G * G);
  for (let it = 0; it < 300; it++)
    for (let y = 1; y < G - 1; y++)
      for (let x = 1, i = y * G + 1; x < G - 1; x++, i++)
        if (alpha[i * 4 + 3]) P[i] += 1.9 * (((P[i - 1] + P[i + 1] + P[i - G] + P[i + G]) / 4 + 1) * alpha[i * 4 + 3] / 255 - P[i]);
  const blur = new Float32Array(G * G);
  for (let y = 1; y < G - 1; y++)
    for (let x = 1, i = y * G + 1; x < G - 1; x++, i++)
      blur[i] = (P[i] * 4 + (P[i - 1] + P[i + 1] + P[i - G] + P[i + G]) * 2 + P[i - G - 1] + P[i - G + 1] + P[i + G - 1] + P[i + G + 1]) / 16;
  P = blur;
  await pause();

  // 3. surface where depth^2 == P, front and back, polygonised by marching cubes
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

  // 4. weld the triangle soup into one skin, then iron out the grid's staircase
  const { pos, index } = weld(soup);
  await pause();
  await smooth(pos, index);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));

  // 5. several ink colours: paint the drawing onto the toy, projected straight through it
  let map = null;
  if (new Set(strokes.map(s => s.col)).size > 1) {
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
    mg.lineWidth = lineW + 3 * cell; paint(mg, strokes, size, true);   // slightly fat first, so the rim of the toy is covered
    mg.lineWidth = lineW; paint(mg, strokes, size, true);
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

  // 6. shadow: the footprint seen from above (how deep the thing is at each x), softened by shrinking it
  const top = document.createElement('canvas');
  top.width = top.height = G;
  const tg = top.getContext('2d');
  for (let i = 0; i < G; i++) {
    let m = 0;
    for (let j = 0; j < G; j++) m = Math.max(m, P[i + j * G]);
    const d = Math.sqrt(m);
    if (d > 0.5) tg.fillRect(i, G / 2 - d, 1, 2 * d);
  }
  const soft = document.createElement('canvas');
  soft.width = soft.height = 16;
  soft.getContext('2d').drawImage(top, 0, 0, 16, 16);
  return { geo, map, shadowMap: new THREE.CanvasTexture(soft), extent: G * cell, w: box.max.x - box.min.x, h: box.max.y - box.min.y,
    depth: box.max.z, x: (x0 + x1) / 2 + midX, ground: (y0 + y1) / 2 - feet };
}

/** Merge the builder's separate triangles into one connected skin. Coordinates are in the -1..1 box. */
function weld(soup) {
  const index = new Uint32Array(soup.length / 3), out = [], seen = new Map(), Q = 8192, R = 2 * Q + 1;
  for (let i = 0; i < index.length; i++) {
    const x = soup[i * 3], y = soup[i * 3 + 1], z = soup[i * 3 + 2];
    const key = ((Math.round(x * Q) + Q) * R + Math.round(y * Q) + Q) * R + Math.round(z * Q) + Q;   // one number per grid point
    let v = seen.get(key);
    if (v === undefined) { v = out.length / 3; seen.set(key, v); out.push(x, y, z); }
    index[i] = v;
  }
  return { pos: new Float32Array(out), index };
}

/** Taubin smoothing: irons out the staircase without shrinking the shape. */
async function smooth(pos, idx, rounds = 12) {
  const nv = pos.length / 3, next = new Float32Array(pos.length), count = new Uint16Array(nv);
  for (let r = 0; r < rounds * 2; r++) {
    const f = r % 2 ? -0.53 : 0.5;                   // shrink step, then inflate step
    next.fill(0); count.fill(0);
    for (let t = 0; t < idx.length; t += 3)
      for (let e = 0; e < 3; e++) {
        const a = idx[t + e], b = idx[t + (e + 1) % 3]; // each edge appears once per direction on a closed mesh
        next[a * 3] += pos[b * 3]; next[a * 3 + 1] += pos[b * 3 + 1]; next[a * 3 + 2] += pos[b * 3 + 2];
        count[a]++;
      }
    for (let v = 0; v < nv; v++) {
      if (!count[v]) continue;
      for (let c = 0; c < 3; c++) pos[v * 3 + c] += f * (next[v * 3 + c] / count[v] - pos[v * 3 + c]);
    }
    if (r % 8 === 7) await pause();
  }
}

/**
 * A drawing is a vehicle when it has at least two round, closed strokes side by side along its bottom,
 * plus something else for a body. Returns those wheels, or null.
 */
function findWheels(strokes) {
  const pts = strokes.flat();
  const ys = pts.map(p => p[1]), xs = pts.map(p => p[0]);
  const top = Math.min(...ys), height = Math.max(...ys) - top, width = Math.max(...xs) - Math.min(...xs);
  const round = [];
  for (const s of strokes) {
    if (s.length < 8) continue;
    const sx = s.map(p => p[0]), sy = s.map(p => p[1]);
    const bw = Math.max(...sx) - Math.min(...sx), bh = Math.max(...sy) - Math.min(...sy);
    const cx = (Math.max(...sx) + Math.min(...sx)) / 2, cy = (Math.max(...sy) + Math.min(...sy)) / 2, r = (bw + bh) / 4;
    const wobble = Math.sqrt(s.reduce((sum, p) => sum + (Math.hypot(p[0] - cx, p[1] - cy) - r) ** 2, 0) / s.length) / r;
    const closed = Math.hypot(s[0][0] - s[s.length - 1][0], s[0][1] - s[s.length - 1][1]) < 0.7 * r;
    if (closed && wobble < 0.22 && bw / bh > 0.65 && bw / bh < 1.55 && r > 8 && r < 0.3 * width && cy > top + 0.5 * height) round.push({ s, cx, cy, r });
  }
  if (round.length < 2 || round.length === strokes.length) return null;
  const floor = Math.max(...round.map(w => w.cy + w.r));
  const wheels = round.filter(w => floor - (w.cy + w.r) < w.r * 0.8).sort((a, b) => a.cx - b.cx);   // bottoms level with each other
  for (let i = 1; i < wheels.length; i++)
    if (wheels[i].cx - wheels[i - 1].cx < (wheels[i].r + wheels[i - 1].r) * 0.8) return null;       // stacked, not side by side
  return wheels.length >= 2 ? wheels : null;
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

// ---------- sound: tiny synthesised blips, no audio files ----------
let audio = null, master = null, soundOn = store.get('sound') !== 'off';
function unlockAudio() {                               // browsers only allow sound after a tap
  try {
    if (!audio) {
      audio = new (window.AudioContext || window.webkitAudioContext)();
      master = audio.createGain();
      master.connect(audio.destination);
    }
    audio.resume();
  } catch { /* silent is fine */ }
}
function blip(from, to, seconds, volume) {
  if (!soundOn || !audio || audio.state !== 'running') return;
  const osc = audio.createOscillator(), gain = audio.createGain(), t = audio.currentTime;
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + seconds);
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + seconds);
  osc.connect(gain).connect(master);
  osc.start(t); osc.stop(t + seconds);
}
const pop = () => blip(240, 900, 0.17, 0.22);          // a drawing comes to life
const boop = () => blip(520, 780, 0.09, 0.14);         // tapped
const snap = () => blip(1800, 900, 0.05, 0.12);        // photo taken
const thud = hit => blip(140, 60, 0.13, clamp(hit / 5000, 0.04, 0.3));  // landed or bumped hard

// ---------- living things ----------
const GRAVITY = 1800, SPEED = 160, DRIVE = 190, MAX_THINGS = 5, SHADOW_Z = -460;
const things = [], sparks = [];
let born = 0, queue = Promise.resolve();

/** Turn strokes into a toy. Builds are queued: they share one mesh builder. Resolves to the toy, or null. */
function addThing(strokes, opts) {
  return queue = queue.then(() => build(strokes, opts)).catch(err => { console.error(err); return null; });
}
async function build(strokes, { lookName = look, quiet = false } = {}) {
  strokes = strokes.filter(s => s.length > 1);
  if (!strokes.length) return null;
  const lucky = COLOURS[Math.floor(Math.random() * 6)];
  for (const s of strokes) s.col = !s.c || s.c === 'surprise' ? lucky : s.c;
  let wheels = findWheels(strokes);
  let built = await inflate(wheels ? strokes.filter(s => !wheels.some(w => w.s === s)) : strokes, PALE[lookName]);
  if (!built && wheels) { wheels = null; built = await inflate(strokes, PALE[lookName]); }   // body too small to stand alone
  if (!built) return null;

  const c = (wheels ? strokes.find(s => !wheels.some(w => w.s === s)) : strokes[0]).col;
  let left = built.x - built.w / 2, right = built.x + built.w / 2, ground = built.ground;
  for (const w of wheels || []) { left = Math.min(left, w.cx - w.r); right = Math.max(right, w.cx + w.r); ground = Math.max(ground, w.cy + w.r); }
  const x = (left + right) / 2;
  const t = { lookName, c, x, px: x, ground, w: right - left, h: ground - (built.ground - built.h), extent: built.extent, shadowMap: built.shadowMap,
    dir: wheels ? 1 : Math.random() < 0.5 ? -1 : 1, vx: 0, z: 0, vz: 0, s: 0, sv: 0, tilt: 0, spin: 0, spinV: 0, roll: 0,
    rest: 0.7, age: 0, bump: 0, held: false, wheels: [], lane: (born++ % MAX_THINGS - 2) * 130 };  // own depth lane: things pass in front of each other, not through
  t.jump = Math.sqrt(2 * GRAVITY * clamp(0.45 * t.h, 40, 170));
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
  t.shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(t.extent, t.extent),
    new THREE.MeshBasicMaterial({ map: t.shadowMap, transparent: true, depthWrite: false }));
  t.shadowOffset = built.x - x;
  t.shadow.add(t.shadowPlane);
  scene.add(t.shadow, t.root);
  things.push(t);
  while (things.length > MAX_THINGS) removeThing(things.shift());
  refreshButtons();
  if (!quiet) {
    pop();
    sparks.push({ x: t.x, y: t.ground - t.h / 2, size: Math.max(t.w, t.h), c, age: 0,
      bits: Array.from({ length: 24 }, () => [Math.random() * TAU, 0.5 + Math.random() * 0.5]) });
  }
  return t;
}
function removeThing(t) {
  scene.remove(t.root, t.shadow);
  t.root.traverse(o => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); });
  t.shadowMap.dispose(); t.shadowPlane.geometry.dispose(); t.shadowPlane.material.dispose();
}

function step(t, dt) {
  t.age += dt; t.bump -= dt;
  if (t.ground > H - 4) t.ground = H - 4;            // screen got shorter (phone rotated): stay on it
  const half = Math.min(t.w / 2, W / 2), vehicle = t.wheels.length > 0;
  if (t.held) {                                      // carried by a finger: the pointer handlers set position
    t.vx *= 0.8; t.vz *= 0.8;                        // its speed (used when it bumps others) fades if the finger stops
  } else if (t.z > 0 || t.vz > 0) {                  // in the air
    t.vz -= GRAVITY * dt; t.z += t.vz * dt; t.x += t.vx * dt;
    if (t.x < half) { t.x = half; t.vx = Math.abs(t.vx) * 0.6; }
    if (t.x > W - half) { t.x = W - half; t.vx = -Math.abs(t.vx) * 0.6; }
    if (t.z <= 0) {                                  // landed
      const hit = -t.vz;
      t.z = 0;
      t.sv -= Math.min(8, hit / 165);                // squash
      if (t.vx) t.dir = Math.sign(t.vx);
      if (hit > t.jump * 1.25) { thud(hit); t.vz = hit * 0.36; t.vx *= 0.7; }   // dropped or thrown: bounce
      else { t.vz = 0; t.vx = 0; t.rest = 0.25 + Math.random() * 0.5; }
    }
  } else if (vehicle) {                              // driving: it goes the way it faces, so a U-turn slows, swings round and pulls away
    if (t.x <= half + 4) t.dir = 1; else if (t.x >= W - half - 4) t.dir = -1;
    t.vx = DRIVE * Math.cos(t.spin);
    t.x = clamp(t.x + t.vx * dt, half, W - half);
    if (Math.random() < dt * 3) t.sv -= 1 + Math.random() * 1.6;   // bumps in the road
  } else if ((t.rest -= dt) <= 0) {                  // standing: time for the next hop
    if (t.x < half + 30) t.dir = 1; else if (t.x > W - half - 30) t.dir = -1;
    t.vz = t.jump; t.vx = t.dir * SPEED;
  }
  t.sv += (-300 * t.s - 14 * t.sv) * dt;
  t.s = clamp(t.s + t.sv * dt, -0.4, 0.4);
  const airborne = !t.held && t.z > 0;
  const lean = airborne ? -0.18 * Math.sign(t.vx) * clamp(t.vz / t.jump, -1.5, 1.5) : 0;
  t.tilt += (lean - t.tilt) * Math.min(1, 12 * dt);
  t.spin += t.spinV * dt;
  t.spinV *= Math.exp(-2.2 * dt);
  if (Math.abs(t.spinV) < 1.5) {                     // settle: toys face front, vehicles face the way they are heading
    const home = vehicle && t.dir < 0 ? Math.PI : 0;
    t.spin += (home + Math.round((t.spin - home) / TAU) * TAU - t.spin) * Math.min(1, 5 * dt);
  }
  t.roll += (t.x - t.px) * Math.cos(t.spin);         // distance travelled nose-first: turns the wheels, also while carried
  t.px = t.x;

  const grow = Math.min(1, t.age / 0.5);             // the flat sketch inflates over half a second
  const stretch = vehicle ? 0 : t.s + (airborne ? 0.1 * Math.min(1.5, Math.abs(t.vz) / t.jump) : 0);
  const yaw = Math.sin(t.age * 1.3) * (vehicle ? 0.24 : 0.6) * grow + t.spin;   // slow turn, so you see it is solid
  const f = 1 - t.lane / camera.position.z;          // cancel perspective, so a thing stays where and as big as it was drawn
  t.root.position.set((t.x - W / 2) * f, (H / 2 - t.ground + t.z) * f, t.lane);
  t.root.rotation.set(0, yaw, t.tilt);
  t.root.scale.set((1 - stretch) * f, (1 + stretch) * f, (0.05 + 0.95 * grow) * f);
  if (vehicle) {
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

/** Toys bump into each other. Each is treated as a ball; a carried toy pushes others but is not pushed. */
function collide() {
  // ponytail: checks every pair, fine for MAX_THINGS = 5; needs a grid if that number grows a lot
  for (let i = 0; i < things.length; i++)
    for (let j = i + 1; j < things.length; j++) {
      const a = things[i], b = things[j];
      if (a.age < 0.5 || b.age < 0.5) continue;      // still inflating
      const dx = b.x - a.x, dy = (b.ground - b.z - b.h / 2) - (a.ground - a.z - a.h / 2);
      const d = Math.hypot(dx, dy), reach = 0.21 * (a.w + a.h + b.w + b.h);
      if (d >= reach || d < 1e-3) continue;
      const wa = a.held ? 0 : 1, wb = b.held ? 0 : 1;
      if (!wa && !wb) continue;
      const nx = dx / d, ny = dy / d, apart = (reach - d) * 0.6 / (wa + wb);   // screen coordinates: y points down
      a.x -= nx * apart * wa; a.z = Math.max(0, a.z + ny * apart * wa);
      b.x += nx * apart * wb; b.z = Math.max(0, b.z - ny * apart * wb);
      const closing = (b.vx - a.vx) * nx + (a.vz - b.vz) * ny;
      if (closing >= 0) continue;                    // already moving apart
      const kick = -1.5 * closing / (wa + wb);
      a.vx -= kick * nx * wa; a.vz += kick * ny * wa;
      b.vx += kick * nx * wb; b.vz -= kick * ny * wb;
      for (const t of [a, b]) {
        if (t.held) continue;
        if (Math.abs(t.vx) > 20) t.dir = Math.sign(t.vx);   // knocked sideways: head that way from now on
        if (t.z <= 0 && t.vz <= 0) { t.vz = 0; if (!t.wheels.length) t.vx = 0; }   // cannot be knocked into the floor
        if (t.bump > 0) continue;                    // still pressed together: one wobble per bump, not one per frame
        t.bump = 0.3;
        t.sv -= Math.min(4, -closing / 300);
        t.spinV += t.vx * 0.003;
      }
      if (closing < -500) thud(-closing);
    }
}

// ---------- fingers: draw on empty space, grab a thing to carry and throw it, tap a thing to make it jump ----------
let strokes = [];                                    // each stroke: an array of [x, y] points with .c = its ink colour
const fingers = new Map();                           // pointer id -> { s: stroke } or { t: thing, ... }
const ray = new THREE.Raycaster();
function thingAt(x, y) {
  ray.setFromCamera(new THREE.Vector2(x / W * 2 - 1, 1 - y / H * 2), camera);
  return ray.intersectObjects(things.map(t => t.root), true)[0]?.object.userData.thing;
}
const newStroke = points => Object.assign(points, { c: colour });
ink.addEventListener('pointerdown', e => {
  closeTray();
  try { ink.setPointerCapture(e.pointerId); } catch { /* keeps working without capture */ }
  const x = e.clientX, y = e.clientY, t = thingAt(x, y);
  if (t) {
    t.held = true; t.vx = t.vz = 0;
    fingers.set(e.pointerId, { t, dx: t.x - x, dy: t.ground - t.z - y, x0: x, y0: y, x, y, time: e.timeStamp, t0: e.timeStamp, vx: 0, vy: 0, moved: false });
    return;
  }
  const s = newStroke([[x, y]]);
  fingers.set(e.pointerId, { s });
  strokes.push(s);
  say('');
});
ink.addEventListener('pointermove', e => {
  const f = fingers.get(e.pointerId);
  if (!f) return;
  if (f.s) {
    const all = e.getCoalescedEvents?.();            // every sample the screen saw, not just one per frame
    for (const c of all?.length ? all : [e]) f.s.push([c.clientX, c.clientY]);
    inkDirty = true;
    refreshButtons();
    return;
  }
  const dt = Math.max(1, e.timeStamp - f.time) / 1000;
  f.vx = f.vx * 0.6 + (e.clientX - f.x) / dt * 0.4;
  f.vy = f.vy * 0.6 + (e.clientY - f.y) / dt * 0.4;
  f.x = e.clientX; f.y = e.clientY; f.time = e.timeStamp;
  if (Math.hypot(f.x - f.x0, f.y - f.y0) > 10) f.moved = true;
  const t = f.t, feet = f.y + f.dy;
  t.x = clamp(f.x + f.dx, 0, W);
  t.vx = f.vx; t.vz = -f.vy;                         // so a carried toy knocks others away
  if (feet > t.ground) { t.ground = Math.min(feet, H - 4); t.z = 0; }   // dragged below its floor: the floor comes along
  else t.z = t.ground - feet;
});
for (const type of ['pointerup', 'pointercancel']) ink.addEventListener(type, e => {
  const f = fingers.get(e.pointerId);
  if (!f) return;
  fingers.delete(e.pointerId);
  if (f.s) {
    if (f.s.length < 2) strokes.splice(strokes.indexOf(f.s), 1);
    refreshButtons();
    return;
  }
  const t = f.t;
  t.held = false;
  if (!f.moved && e.timeStamp - f.t0 < 350) {        // a tap: jump and twirl
    t.vz = t.jump * 1.15; t.vx = 0; t.spinV = 14 * t.dir;
    boop();
  } else {                                           // a throw
    if (e.timeStamp - f.time > 120) f.vx = f.vy = 0; // finger had stopped before letting go
    t.vx = clamp(f.vx, -2600, 2600);
    t.vz = clamp(-f.vy, -2600, 2600);
    t.spinV += t.vx * 0.006;
    if (t.z <= 0) t.vz = Math.max(0, t.vz);
  }
});

function drawInk(cursor, dt) {
  ctx.clearRect(0, 0, W, H);
  ctx.lineJoin = ctx.lineCap = 'round';
  for (const glow of [true, false])                   // soft halo first, then the line itself in its ink colour
    for (const s of strokes) {
      if (s.length < 2) continue;
      const c = s.c === 'surprise' ? '#8fe0ff' : s.c;
      ctx.lineWidth = glow ? 11 : 4.5;
      ctx.strokeStyle = glow ? 'rgba(255,255,255,.4)' : s.c === 'surprise' ? '#fff' : c;
      ctx.shadowColor = c; ctx.shadowBlur = glow ? 22 : 0;
      ctx.beginPath();
      s.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
      ctx.stroke();
    }
  ctx.shadowBlur = 0;
  for (const k of sparks) {                           // flash ring + flying sparks when a drawing comes to life
    k.age += dt;
    const t = k.age / 0.8, fade = (1 - t) ** 2;
    if (t >= 1) continue;
    ctx.strokeStyle = `rgba(255,255,255,${fade})`;
    ctx.lineWidth = 1 + 7 * fade;
    ctx.beginPath(); ctx.arc(k.x, k.y, k.size * (0.3 + 0.8 * t), 0, TAU); ctx.stroke();
    const reach = k.size * (0.4 + 0.9 * (1 - (1 - t) ** 3));   // fast out, then slowing
    for (const [angle, speed] of k.bits) {
      const x = k.x + Math.cos(angle) * reach * speed, y = k.y + Math.sin(angle) * reach * speed;
      ctx.fillStyle = k.c; ctx.beginPath(); ctx.arc(x, y, 1 + 8 * fade, 0, TAU); ctx.fill();
      ctx.fillStyle = `rgba(255,255,255,${fade})`; ctx.beginPath(); ctx.arc(x, y, 0.5 + 3 * fade, 0, TAU); ctx.fill();
    }
  }
  for (let i = sparks.length - 1; i >= 0; i--) if (sparks[i].age >= 0.8) sparks.splice(i, 1);
  if (cursor) {
    ctx.fillStyle = cursor.pinch ? '#ffd028' : 'rgba(255,255,255,.7)';
    ctx.beginPath(); ctx.arc(cursor.x, cursor.y, 9, 0, TAU); ctx.fill();
  }
}

// ---------- device camera as the background ----------
let facing = 'environment', stream = null, wantCamera = false;
function testPattern() {                              // ?fakecam: a moving picture that stands in for a camera
  const c = document.createElement('canvas');
  c.width = 640; c.height = 480;
  const g = c.getContext('2d');
  setInterval(() => {
    const t = performance.now() / 1000;
    for (let i = 0; i < 8; i++) { g.fillStyle = `hsl(${i * 45 + t * 40}, 70%, ${35 + 20 * Math.sin(t + i)}%)`; g.fillRect(i * 80, 0, 80, 480); }
    g.fillStyle = '#fff'; g.fillRect(320 + 250 * Math.sin(t), 200, 60, 60);
    g.fillStyle = '#000'; g.font = '40px sans-serif'; g.fillText('TEST CAMERA', 20, 60);
  }, 33);
  return c.captureStream(30);
}
async function startCamera() {
  wantCamera = true;
  stream?.getTracks().forEach(t => t.stop());
  try {
    if (!fakecam && !navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: isSecureContext ? 'Unsupported' : 'Insecure' });
    stream = fakecam ? testPattern() : await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    video.srcObject = stream;
    await video.play();
    mirrored = !fakecam && stream.getVideoTracks()[0].getSettings().facingMode !== 'environment';  // selfie cams and laptop webcams act like a mirror
    scene.background = room.material.map = camTex;
    room.material.color.setScalar(1.25);
    room.material.needsUpdate = true;
    live = true; envAge = Infinity;
    fitBackdrop();
    const cams = fakecam ? [] : (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
    $('flip').hidden = cams.length < 2;
    return true;
  } catch (err) {
    stream = null; live = false;
    scene.background = room.material.map = backdrop;
    room.material.color.setScalar(2.6);
    room.material.needsUpdate = true;
    envAge = Infinity;
    $('flip').hidden = true;
    say(({
      NotAllowedError: 'Camera access is blocked. Allow the camera for this site in your browser settings, then reload.',
      NotFoundError: 'No camera found on this device.',
      NotReadableError: 'The camera is busy in another app. Close it there, then reload.',
      Unsupported: 'This browser cannot open the camera. Open this page in Safari or Chrome.',
      Insecure: 'The camera needs an https:// address.',
    }[err.name] || 'Camera problem (' + err.name + ').') + ' You can still draw.', 0);
    return false;
  }
}
document.addEventListener('visibilitychange', () => {  // phones pause the camera when you leave the page
  if (document.hidden || !wantCamera) return;
  if (stream?.getVideoTracks()[0]?.readyState === 'live') video.play().catch(() => {});
  else startCamera();
});

// ---------- optional: draw in the air by pinching (hand tracking; needs to be online the first time) ----------
let hands = null, airOn = false, pinching = false, tip = null;
function setAir(on) { airOn = on; $('air').setAttribute('aria-pressed', on); }
async function toggleAir() {
  if (!airOn && !live) return say('Drawing in the air needs the camera.');
  setAir(!airOn);
  if (!airOn) return say('');
  if (hands) return say('Pinch thumb and finger in front of the camera to draw.');
  say('Loading hand tracking…', 0);
  try {
    const mp = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
    const files = await mp.FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm');
    const open = delegate => mp.HandLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task', delegate },
      runningMode: 'VIDEO', numHands: 1,
    });
    hands = await open('GPU').catch(() => open('CPU'));   // some phones cannot run it on the graphics chip
    say('Pinch thumb and finger in front of the camera to draw.');
  } catch (err) {
    setAir(false);
    say('Hand tracking could not load. Check the connection and try again.');
  }
}
function trackHand() {
  if (!airOn || !hands || video.readyState < 2) return null;
  let lm;
  try { lm = hands.detectForVideo(video, performance.now()).landmarks[0]; }
  catch (err) { setAir(false); say('Hand tracking stopped. Tap the hand button to try again.'); return null; }
  if (!lm) { pinching = false; tip = null; return null; }
  // video pixel -> screen pixel, same crop and mirror as the background
  const k = Math.max(W / video.videoWidth, H / video.videoHeight);
  const at = i => {
    const x = lm[i].x * video.videoWidth * k + (W - video.videoWidth * k) / 2;
    return [mirrored ? W - x : x, lm[i].y * video.videoHeight * k + (H - video.videoHeight * k) / 2];
  };
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const ratio = dist(at(4), at(8)) / (dist(at(0), at(9)) + 1e-6);   // thumb-to-index gap relative to hand size
  const was = pinching;
  pinching = ratio < (pinching ? 0.45 : 0.3);                        // two thresholds stop flicker
  const p = at(8);
  tip = tip ? [tip[0] * 0.5 + p[0] * 0.5, tip[1] * 0.5 + p[1] * 0.5] : p;  // smooth jitter
  if (pinching) {
    if (!was) strokes.push(newStroke([]));
    strokes[strokes.length - 1].push(tip);
    refreshButtons();
  }
  return { x: tip[0], y: tip[1], pinch: pinching };
}

// ---------- buttons ----------
let busy = false, taughtGrab = false;
function refreshButtons() {
  const drawn = strokes.some(s => s.length > 1);
  $('make').disabled = busy || !drawn;
  $('undo').disabled = $('clear').disabled = !strokes.length && !things.length;
}
async function make() {
  if (busy || !strokes.some(s => s.length > 1)) return;
  busy = true;
  const mine = strokes;                                // keep drawing while it builds: new strokes go to the next toy
  strokes = []; inkDirty = true;
  refreshButtons();
  const t = await addThing(mine);
  busy = false;
  if (!t) { strokes = mine.concat(strokes); inkDirty = true; say('Draw something a bit bigger.'); }
  else if (!taughtGrab) { taughtGrab = true; say(t.wheels.length ? 'It drives. Grab it, throw it, or tap it.' : 'Grab it, throw it, or tap it.', 5000); }
  refreshButtons();
}
function undo() {                                      // last stroke first; with no strokes left, the newest thing
  if (strokes.pop()) inkDirty = true;
  else if (things.length) removeThing(things.pop());
  refreshButtons();
}
function clearAll() {
  strokes = []; inkDirty = true;
  things.splice(0).forEach(removeThing);
  refreshButtons();
}
$('make').onclick = make;
$('undo').onclick = undo;
$('clear').onclick = clearAll;
$('air').onclick = toggleAir;
$('flip').onclick = () => { facing = facing === 'environment' ? 'user' : 'environment'; startCamera(); };
function showSound() {
  $('sound').setAttribute('aria-label', soundOn ? 'Sound on' : 'Sound off');
  $('sound').title = soundOn ? 'Sound on' : 'Sound off';
  $('waves').setAttribute('d', soundOn ? 'M15.5 9.2a4 4 0 0 1 0 5.6M18.2 6.5a8 8 0 0 1 0 11' : 'M16 9.5l5 5M21 9.5l-5 5');
}
$('sound').onclick = () => { soundOn = !soundOn; store.set('sound', soundOn ? 'on' : 'off'); showSound(); if (soundOn) { unlockAudio(); boop(); } };
showSound();

// ink colour and look tray
function closeTray() { $('tray').hidden = true; $('style').setAttribute('aria-expanded', 'false'); }
function showStyle() {
  $('style').style.setProperty('--swatch', colour === 'surprise' ? SURPRISE : colour);
  for (const b of $('looks').children) b.setAttribute('aria-pressed', b.textContent === look);
  for (const b of $('colours').children) b.setAttribute('aria-pressed', b.dataset.c === colour);
}
for (const name of Object.keys(LOOKS)) {
  const b = document.createElement('button');
  b.className = 'chip'; b.textContent = name;
  b.onclick = () => { look = name; store.set('look', name); showStyle(); };
  $('looks').append(b);
}
const COLOUR_NAMES = ['Tomato', 'Sunflower', 'Mint', 'Sky', 'Grape', 'Bubblegum', 'Milk', 'Liquorice'];
for (const c of ['surprise', ...COLOURS]) {
  const b = document.createElement('button');
  b.className = 'dot'; b.dataset.c = c;
  b.style.setProperty('--c', c === 'surprise' ? SURPRISE : c);
  b.setAttribute('aria-label', c === 'surprise' ? 'Surprise me' : COLOUR_NAMES[COLOURS.indexOf(c)]);
  b.title = b.getAttribute('aria-label');
  b.onclick = () => { colour = c; store.set('colour', c); showStyle(); };
  $('colours').append(b);
}
$('style').onclick = () => {
  const open = $('tray').hidden;
  $('tray').hidden = !open;
  $('style').setAttribute('aria-expanded', open);
};
showStyle();

addEventListener('keydown', e => {
  if ($('start').hidden === false) return;
  const run = { ' ': make, c: clearAll, z: undo, r: toggleRecord, p: photo }[e.key];
  if (run) { e.preventDefault(); run(); }              // preventDefault: Space must not also press the focused button
});

// ---------- photo and video of the picture: camera + toys + drawing, without the buttons ----------
/** Phone: the share sheet (Save, Instagram, …). Computer: a plain download. False if the person backed out. */
async function deliver(file) {
  try {
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] });
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file); a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
    return true;
  } catch (err) {
    if (err.name !== 'AbortError') say('It could not be saved (' + err.name + '). Try again.', 0);
    return false;
  }
}
function snapshot(canvas) {                             // the 3D picture is only readable right after it is drawn
  const g = canvas.getContext('2d');
  g.drawImage(renderer.domElement, 0, 0, canvas.width, canvas.height);
  g.drawImage(ink, 0, 0, canvas.width, canvas.height);
}
function photo() {
  if (clip) return;
  closeTray();
  const c = document.createElement('canvas'), k = renderer.getPixelRatio();
  c.width = W * k; c.height = H * k;
  renderer.render(scene, camera);
  snapshot(c);
  // built without waiting, so the share sheet still counts as opened by this tap
  const bytes = Uint8Array.from(atob(c.toDataURL('image/jpeg', 0.92).split(',')[1]), ch => ch.charCodeAt(0));
  snap();
  $('flash').classList.remove('go'); void $('flash').offsetWidth; $('flash').classList.add('go');
  deliver(new File([bytes], 'draw-it-real.jpg', { type: 'image/jpeg' }));
}
$('photo').onclick = photo;

const recType = window.MediaRecorder && ['video/mp4', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t));
const MAX_SECONDS = 60;
let rec = null, film = null, clip = null, recStart = 0;
$('rec').hidden = !recType;
function toggleRecord() {
  if (!recType || clip) return;
  if (rec) return rec.stop();
  closeTray();
  film = document.createElement('canvas');             // kept in the page (1px, see CSS): some browsers only film attached canvases
  film.id = 'film';
  const k = Math.min(renderer.getPixelRatio(), 1280 / Math.max(W, H));
  film.width = Math.round(W * k / 2) * 2; film.height = Math.round(H * k / 2) * 2;   // video encoders want even sizes
  document.body.append(film);
  snapshot(film);
  const options = { mimeType: recType, videoBitsPerSecond: 8e6 };
  const picture = film.captureStream(30);
  let tap = null;                                      // the toy sounds, recorded too; mute the sound button to record silent
  try {
    if (soundOn && master && audio.state === 'running') {
      tap = audio.createMediaStreamDestination();
      master.connect(tap);
      rec = new MediaRecorder(new MediaStream([...picture.getVideoTracks(), ...tap.stream.getAudioTracks()]), options);
    }
  } catch { rec = null; }
  if (!rec) { if (tap) { master.disconnect(tap); tap = null; } rec = new MediaRecorder(picture, options); }
  const chunks = [];
  rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  rec.onstop = () => {
    if (tap) master.disconnect(tap);
    clip = new File(chunks, 'draw-it-real.' + (recType.includes('mp4') ? 'mp4' : 'webm'), { type: recType });
    film.remove(); rec = film = null;
    $('rec').setAttribute('aria-pressed', 'false'); $('rec').setAttribute('aria-label', 'Record video');
    $('rectime').hidden = true;
    $('clipinfo').textContent = 'Video ready, ' + (clip.size / 1e6).toFixed(1) + ' MB';
    $('bottom').hidden = true; $('clipbar').hidden = false;
  };
  rec.start(1000);
  recStart = performance.now();
  $('rec').setAttribute('aria-pressed', 'true'); $('rec').setAttribute('aria-label', 'Stop recording');
  $('rectime').hidden = false;
}
function filmFrame() {
  snapshot(film);
  const s = Math.floor((performance.now() - recStart) / 1000);
  $('rectime').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  if (s >= MAX_SECONDS && rec?.state === 'recording') rec.stop();
}
function closeClip() {
  clip = null;
  $('clipbar').hidden = true; $('bottom').hidden = false;
}
$('rec').onclick = toggleRecord;
$('discard').onclick = closeClip;
$('save').onclick = async () => { if (await deliver(clip)) { closeClip(); say('Saved.'); } };   // backed out: keep the video to try again

// ---------- main loop ----------
let last = performance.now(), hadCursor = false, slow = 0;
renderer.setAnimationLoop(now => {
  const raw = (now - last) / 1000, dt = Math.min(raw, 0.05);
  last = now;
  if (raw < 0.25) {                                    // struggling phone: trade sharpness for smoothness
    slow = raw > 0.045 ? slow + raw : Math.max(0, slow - raw * 2);
    if (slow > 2.5 && quality > 1) { quality = Math.max(1, quality - 0.5); slow = 0; resize(); }
  }
  const cursor = trackHand();
  for (const t of things) step(t, dt);
  collide();
  envAge += dt;
  if (envAge > (live ? 1 : Infinity) || envAge === Infinity) refreshEnv();
  if (inkDirty || cursor || hadCursor || sparks.length) { drawInk(cursor, dt); inkDirty = false; }
  hadCursor = !!cursor;
  renderer.render(scene, camera);
  if (film) filmFrame();                               // right after rendering, while the 3D picture is still readable
});

// ---------- start screen ----------
const pen = (points, c) => Object.assign(points, { c });
const ring = (cx, cy, r, c) => pen(Array.from({ length: 41 }, (_, i) => [cx + r * Math.cos(i * Math.PI / 20), cy + r * Math.sin(i * Math.PI / 20)]), c);
const star = (cx, cy, r, c) => pen(Array.from({ length: 11 }, (_, i) => [cx + (i % 2 ? 0.42 : 1) * r * Math.sin(i * Math.PI / 5), cy - (i % 2 ? 0.42 : 1) * r * Math.cos(i * Math.PI / 5)]), c);
const heart = (cx, cy, r, c) => pen(Array.from({ length: 49 }, (_, i) => {
  const a = i * TAU / 48;
  return [cx + r * Math.sin(a) ** 3, cy - r / 16 * (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a))];
}), c);
const car = (cx, cy, r, c) => [
  pen([[-1, 0.1], [-1, -0.25], [-0.55, -0.3], [-0.3, -0.72], [0.35, -0.72], [0.62, -0.3], [1, -0.2], [1, 0.1], [-1, 0.1]].map(([x, y]) => [cx + x * r, cy + y * r]), c),
  ring(cx - 0.55 * r, cy + 0.18 * r, 0.3 * r, '#23252b'), ring(cx + 0.55 * r, cy + 0.18 * r, 0.3 * r, '#23252b'),
];
const face = (cx, cy, r) => [
  ring(cx, cy, r, '#ffc928'), ring(cx - 0.35 * r, cy - 0.25 * r, 0.13 * r, '#23252b'), ring(cx + 0.35 * r, cy - 0.25 * r, 0.13 * r, '#23252b'),
  pen(Array.from({ length: 15 }, (_, i) => [cx + 0.5 * r * Math.cos(Math.PI * (0.2 + 0.6 * i / 14)), cy + 0.1 * r + 0.5 * r * Math.sin(Math.PI * (0.2 + 0.6 * i / 14))]), '#ff4d3d'),
];
function sampleToys(yCentre) {                         // the live hero behind the title, and the ?demo scene
  const u = Math.min(W / 5.5, H / 7, 130);
  const recipe = [
    [[star(W * 0.5, yCentre, u, '#ffc928')], 'Plastic'],
    [[heart(W * 0.2, yCentre - u * 0.4, u * 0.8, '#ff5fa8')], 'Metal'],
    [car(W * 0.78, yCentre + u * 0.2, u * 0.95, '#ff4d3d'), 'Plastic'],
  ];
  if (demo) recipe.push([face(W * 0.35, yCentre + u * 2, u * 0.8), 'Plastic']);
  for (const [s, lookName] of recipe) addThing(s, { lookName, quiet: true }).then(t => { if (t && started && !demo) removeThing(things.splice(things.indexOf(t), 1)[0]); });
}
let started = false;
function begin() {
  started = true;
  unlockAudio();
  things.splice(0).forEach(removeThing);
  $('start').hidden = true; $('top').hidden = false; $('bottom').hidden = false;
  refreshButtons();
}
$('go').onclick = async () => {
  begin();
  if (await startCamera()) say('Draw a shape with your finger.', 6000);
};
$('nocam').onclick = () => { begin(); $('flip').hidden = true; say('Draw a shape with your finger.', 6000); };

if ('serviceWorker' in navigator && (location.protocol === 'https:' || params.has('sw'))) navigator.serviceWorker.register('sw.js').catch(() => {});

if (demo) {
  begin();
  if (fakecam) startCamera();
  window.app = { things, addThing, findWheels, get audio() { return audio?.state; }, get recTracks() { return rec?.stream.getTracks().map(t => t.kind).join('+'); }, get strokes() { return strokes; }, get quality() { return quality; }, shapes: { ring, star, heart, car, face, pen } };
  // self-check: a drawn circle must come out as a sphere, a car must be seen as a vehicle and a snowman must not
  const t0 = performance.now();
  const ball = await inflate([ring(300, 300, 100, '#fff')]);
  const ms = Math.round(performance.now() - t0);
  ball.geo.computeBoundingBox();
  const b = ball.geo.boundingBox, depth = b.max.z, width = (b.max.x - b.min.x) / 2;
  const checks = {
    sphere: Math.abs(depth - 100) < 12 && Math.abs(width - 100) < 12 && Math.abs(b.min.z + depth) < 2 && Math.abs(b.min.y) < 1,
    carHasTwoWheels: findWheels(car(400, 300, 150, '#f00'))?.length === 2,
    snowmanHasNone: findWheels([ring(300, 400, 90, '#fff'), ring(300, 270, 60, '#fff')]) === null,
    faceHasNone: findWheels(face(300, 300, 100)) === null,
  };
  const ok = Object.values(checks).every(Boolean);
  console.log(ok ? 'demo ok' : 'DEMO FAILED', JSON.stringify(checks), 'build ms', ms, 'vertices', ball.geo.attributes.position.count);
  document.title = ok ? 'demo ok' : 'DEMO FAILED';
  sampleToys(H * 0.36);
} else {
  sampleToys(H * 0.27);
  $('go').textContent = 'Start camera';
  $('go').disabled = false;
  $('nocam').hidden = false;
}
