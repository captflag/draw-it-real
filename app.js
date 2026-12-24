// Draw it real — draw on the camera picture, the drawing inflates into a 3D toy you can grab, throw and film.
// Test hooks (no phone needed):  ?demo     skips the start screen, runs the self-check, spawns sample toys
//                                ?fakecam  feeds a moving test pattern in place of a real camera
import * as THREE from 'three';
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const demo = params.has('demo'), fakecam = params.has('fakecam');
const video = $('cam'), ink = $('ink'), ctx = ink.getContext('2d');
const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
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
// plus three soft "windows" that give glossy highlights. Re-baked a few times a second while the camera runs.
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
const COLOURS = ['#ff4d3d', '#ffc928', '#23c58a', '#2aa8ff', '#8b5cf6', '#ff5fa8', '#f4f1ea', '#23252b'];
const SURPRISE = 'conic-gradient(#ff4d3d, #ffc928, #23c58a, #2aa8ff, #8b5cf6, #ff5fa8, #ff4d3d)';
let look = LOOKS[store.get('look')] ? store.get('look') : 'Plastic';
let colour = COLOURS.includes(store.get('colour')) ? store.get('colour') : 'surprise';
const pickColour = () => colour === 'surprise' ? COLOURS[Math.floor(Math.random() * 6)] : colour;
const makeMaterial = (lookName, c) => new THREE.MeshPhysicalMaterial(LOOKS[lookName](new THREE.Color(c)));

// ---------- drawing -> 3D mesh ----------
const G = 96;                                        // grid cells per side (and per depth)
const cubes = new MarchingCubes(G, new THREE.MeshBasicMaterial(), false, false, 300000);  // used as a mesh builder only, never shown

/** Inflate the drawn strokes like a balloon: returns a closed, smooth 3D mesh and a shadow of the right shape. */
function inflate(strokes) {
  strokes = strokes.filter(s => s.length > 1);       // a stray tap is not a drawing
  if (!strokes.length) return null;
  const pts = strokes.flat();
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const w = x1 - x0, h = y1 - y0, size = Math.max(w, h);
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
  for (const s of strokes) {
    g.beginPath();
    s.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]));
    const a = s[0], b = s[s.length - 1];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.25 * size) { g.closePath(); g.fill(); }  // ends meet: a closed shape
    g.stroke();
  }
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

  // 3. surface where depth^2 == P, front and back, polygonised by marching cubes, then ironed smooth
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
  let geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(cubes.geometry.attributes.position.array.slice(0, n * 3), 3));
  geo = smooth(mergeVertices(geo, 1e-4));
  const scale = G * cell / 2;                        // marching cubes works in a -1..1 box
  geo.scale(scale, scale, scale);
  geo.computeBoundingBox();
  const box = geo.boundingBox, midX = (box.min.x + box.max.x) / 2, feet = box.min.y;
  geo.translate(-midX, -feet, 0);                    // pivot at the "feet", measured on the real mesh

  // 4. shadow: the footprint seen from above (how deep the thing is at each x), softened by shrinking it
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
  return { geo, shadowMap: new THREE.CanvasTexture(soft), extent: G * cell, w: box.max.x - box.min.x, h: box.max.y - box.min.y,
    x: (x0 + x1) / 2 + midX, ground: (y0 + y1) / 2 - feet };
}

/** Taubin smoothing: irons out the grid's staircase without shrinking the shape. Expects an indexed geometry. */
function smooth(geo, rounds = 12) {
  const pos = geo.attributes.position.array, idx = geo.index.array, nv = pos.length / 3;
  const next = new Float32Array(pos.length), count = new Uint16Array(nv);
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
  }
  geo.computeVertexNormals();
  return geo;
}

// ---------- sound: three tiny synthesised blips, no audio files ----------
let audio = null, soundOn = store.get('sound') !== 'off';
function unlockAudio() {                               // browsers only allow sound after a tap
  try { audio ??= new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch { /* silent is fine */ }
}
function blip(from, to, seconds, volume) {
  if (!soundOn || !audio || audio.state !== 'running') return;
  const osc = audio.createOscillator(), gain = audio.createGain(), t = audio.currentTime;
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + seconds);
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + seconds);
  osc.connect(gain).connect(audio.destination);
  osc.start(t); osc.stop(t + seconds);
}
const pop = () => blip(240, 900, 0.17, 0.22);          // a drawing comes to life
const boop = () => blip(520, 780, 0.09, 0.14);         // tapped
const thud = hit => blip(140, 60, 0.13, clamp(hit / 5000, 0.04, 0.3));  // landed hard

// ---------- living things ----------
const GRAVITY = 1800, SPEED = 160, MAX_THINGS = 5, SHADOW_Z = -460;
const things = [], sparks = [];
let born = 0;

function addThing(strokes, { lookName = look, c = pickColour(), quiet = false } = {}) {
  const built = inflate(strokes);
  if (!built) return null;
  const t = { ...built, lookName, c, dir: Math.random() < 0.5 ? -1 : 1, vx: 0, z: 0, vz: 0, s: 0, sv: 0, tilt: 0, spin: 0, spinV: 0,
    rest: 0.7, age: 0, held: false, lane: (born++ % MAX_THINGS - 2) * 130 };  // own depth lane: things pass in front of each other, not through
  t.jump = Math.sqrt(2 * GRAVITY * clamp(0.45 * t.h, 40, 170));
  t.mesh = new THREE.Mesh(t.geo, makeMaterial(lookName, c));
  t.mesh.userData.thing = t;
  t.shadow = new THREE.Group();
  t.shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(t.extent, t.extent),
    new THREE.MeshBasicMaterial({ map: t.shadowMap, transparent: true, depthWrite: false }));
  t.shadow.add(t.shadowPlane);
  scene.add(t.shadow, t.mesh);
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
  scene.remove(t.mesh, t.shadow);
  t.geo.dispose(); t.mesh.material.dispose(); t.shadowMap.dispose(); t.shadowPlane.geometry.dispose(); t.shadowPlane.material.dispose();
}

function step(t, dt) {
  t.age += dt;
  if (t.ground > H - 4) t.ground = H - 4;            // screen got shorter (phone rotated): stay on it
  const half = Math.min(t.w / 2, W / 2);
  if (t.held) {
    // carried by a finger: position is set by the pointer handlers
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
  if (Math.abs(t.spinV) < 1.5) t.spin += (Math.round(t.spin / TAU) * TAU - t.spin) * Math.min(1, 5 * dt);  // settle facing front

  const grow = Math.min(1, t.age / 0.5);             // the flat sketch inflates over half a second
  const stretch = t.s + (airborne ? 0.1 * Math.min(1.5, Math.abs(t.vz) / t.jump) : 0);
  const yaw = Math.sin(t.age * 1.3) * 0.6 * grow + t.spin;   // slow turn, so you see it is solid
  const f = 1 - t.lane / camera.position.z;          // cancel perspective, so a thing stays where and as big as it was drawn
  t.mesh.position.set((t.x - W / 2) * f, (H / 2 - t.ground + t.z) * f, t.lane);
  t.mesh.rotation.set(0, yaw, t.tilt);
  t.mesh.scale.set((1 - stretch) * f, (1 + stretch) * f, (0.05 + 0.95 * grow) * f);
  const k = 1 / (1 + t.z / 160), fs = 1 - SHADOW_Z / camera.position.z;   // higher up -> smaller, fainter shadow
  t.shadow.position.set((t.x - W / 2) * fs, (H / 2 - t.ground) * fs, SHADOW_Z);
  t.shadow.scale.set(fs * k, fs * k * 0.3, 1);       // 0.3: the floor is seen at a shallow angle
  t.shadowPlane.rotation.z = yaw;
  t.shadowPlane.material.opacity = 0.45 * k * grow;
}

// ---------- fingers: draw on empty space, grab a thing to carry and throw it, tap a thing to make it jump ----------
let strokes = [];
const fingers = new Map();                           // pointer id -> { s: stroke } or { t: thing, ... }
const ray = new THREE.Raycaster();
function thingAt(x, y) {
  ray.setFromCamera(new THREE.Vector2(x / W * 2 - 1, 1 - y / H * 2), camera);
  return ray.intersectObjects(things.map(t => t.mesh))[0]?.object.userData.thing;
}
ink.addEventListener('pointerdown', e => {
  closeTray();
  try { ink.setPointerCapture(e.pointerId); } catch { /* keeps working without capture */ }
  const x = e.clientX, y = e.clientY, t = thingAt(x, y);
  if (t) {
    t.held = true; t.vx = t.vz = 0;
    fingers.set(e.pointerId, { t, dx: t.x - x, dy: t.ground - t.z - y, x0: x, y0: y, x, y, time: e.timeStamp, t0: e.timeStamp, vx: 0, vy: 0, moved: false });
    return;
  }
  const s = [[x, y]];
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
  for (const [width, color, glow] of [[10, 'rgba(110,210,255,.55)', 24], [3.5, '#fff', 0]]) {
    ctx.lineWidth = width; ctx.strokeStyle = color; ctx.shadowColor = '#5cf'; ctx.shadowBlur = glow;
    for (const s of strokes) {
      if (s.length < 2) continue;
      ctx.beginPath();
      s.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
      ctx.stroke();
    }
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

// ---------- optional: draw in the air by pinching (hand tracking) ----------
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
    if (!was) strokes.push([]);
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
function make() {
  if (busy || !strokes.some(s => s.length > 1)) return;
  busy = true;
  refreshButtons();
  say('Making…', 0);
  requestAnimationFrame(() => setTimeout(() => {       // let "Making…" appear before the heavy work
    busy = false;
    if (addThing(strokes)) {
      strokes = []; inkDirty = true;
      if (taughtGrab) say(''); else { taughtGrab = true; say('Grab it, throw it, or tap it.', 5000); }
    } else say('Draw something a bit bigger.');
    refreshButtons();
  }));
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

// look and colour tray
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
  const run = { ' ': make, c: clearAll, z: undo, r: toggleRecord }[e.key];
  if (run) { e.preventDefault(); run(); }              // preventDefault: Space must not also press the focused button
});

// ---------- record a video of the picture: camera + toys + drawing, without the buttons ----------
const recType = window.MediaRecorder && ['video/mp4', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t));
const MAX_SECONDS = 60;
let rec = null, film = null, clip = null, recStart = 0;
$('recwrap').hidden = !recType;
function toggleRecord() {
  if (!recType || clip) return;
  if (rec) return rec.stop();
  closeTray();
  film = document.createElement('canvas');             // kept in the page (1px, see CSS): some browsers only film attached canvases
  film.id = 'film';
  const k = Math.min(renderer.getPixelRatio(), 1280 / Math.max(W, H));
  film.width = Math.round(W * k / 2) * 2; film.height = Math.round(H * k / 2) * 2;   // video encoders want even sizes
  document.body.append(film);
  filmFrame();
  const chunks = [];
  rec = new MediaRecorder(film.captureStream(30), { mimeType: recType, videoBitsPerSecond: 8e6 });
  rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  rec.onstop = () => {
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
  const g = film.getContext('2d');
  g.drawImage(renderer.domElement, 0, 0, film.width, film.height);
  g.drawImage(ink, 0, 0, film.width, film.height);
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
$('save').onclick = async () => {
  try {
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [clip] })) {
      await navigator.share({ files: [clip] });        // phone: share sheet (Save Video, Instagram, …)
    } else {                                           // computer: plain download
      const a = document.createElement('a');
      a.href = URL.createObjectURL(clip); a.download = clip.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
  } catch (err) {
    if (err.name !== 'AbortError') say('The video could not be saved (' + err.name + '). Try again.', 0);
    return;                                            // share sheet closed: keep the video so they can try again
  }
  closeClip();
  say('Saved.');
};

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
  envAge += dt;
  if (envAge > (live ? 1 : Infinity) || envAge === Infinity) refreshEnv();
  if (inkDirty || cursor || hadCursor || sparks.length) { drawInk(cursor, dt); inkDirty = false; }
  hadCursor = !!cursor;
  renderer.render(scene, camera);
  if (film) filmFrame();                               // right after rendering, while the 3D picture is still readable
});

// ---------- start screen ----------
const ring = (cx, cy, r) => Array.from({ length: 41 }, (_, i) => [cx + r * Math.cos(i * Math.PI / 20), cy + r * Math.sin(i * Math.PI / 20)]);
const star = (cx, cy, r) => Array.from({ length: 11 }, (_, i) => [cx + (i % 2 ? 0.42 : 1) * r * Math.sin(i * Math.PI / 5), cy - (i % 2 ? 0.42 : 1) * r * Math.cos(i * Math.PI / 5)]);
const heart = (cx, cy, r) => Array.from({ length: 49 }, (_, i) => {
  const a = i * TAU / 48;
  return [cx + r / 16 * 16 * Math.sin(a) ** 3, cy - r / 16 * (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a))];
});
const squiggle = (cx, cy, r) => Array.from({ length: 45 }, (_, i) => [cx - r + i * r / 22, cy + 0.6 * r * Math.sin(i / 5)]);
function sampleToys(yCentre) {                         // the live hero behind the title, and the ?demo scene
  const u = Math.min(W / 5.5, H / 7, 130);
  const recipe = [
    [[star(W * 0.5, yCentre, u)], 'Plastic', '#ffc928'],
    [[heart(W * 0.2, yCentre - u * 0.4, u * 0.8)], 'Metal', '#ff5fa8'],
    [[squiggle(W * 0.8, yCentre + u * 0.3, u * 0.8)], 'Jelly', '#2aa8ff'],
  ];
  recipe.forEach(([s, lookName, c], i) => setTimeout(() => { if (!started || demo) addThing(s, { lookName, c, quiet: true }); }, 150 + i * 350));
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

if (demo) {
  // self-check: a drawn circle must come out as a sphere
  const t0 = performance.now();
  const ball = inflate([ring(300, 300, 100)]);
  console.log('build ms', Math.round(performance.now() - t0), 'vertices', ball.geo.attributes.position.count);
  ball.geo.computeBoundingBox();
  const b = ball.geo.boundingBox, depth = b.max.z, width = (b.max.x - b.min.x) / 2;
  const ok = Math.abs(depth - 100) < 12 && Math.abs(width - 100) < 12 && Math.abs(b.min.z + depth) < 2 && Math.abs(b.min.y) < 3;
  console.log(ok ? 'demo ok' : 'DEMO FAILED', { depth, width, back: b.min.z, feet: b.min.y });
  document.title = ok ? 'demo ok' : 'DEMO FAILED';
  begin();
  if (fakecam) startCamera();
  sampleToys(H * 0.5);
  window.app = { things, addThing, get strokes() { return strokes; }, get quality() { return quality; }, shapes: { ring, star, heart, squiggle } };
} else {
  sampleToys(H * 0.27);
  $('go').textContent = 'Start camera';
  $('go').disabled = false;
  $('nocam').hidden = false;
}
