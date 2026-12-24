// Pure logic: no page, no camera, no 3D library. Everything here runs under `node --test` (see tests/).

export const TAU = Math.PI * 2;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const GRAVITY = 1800, SPEED = 160, DRIVE = 190, MAX_SPEED = 2600;   // pixels and seconds
export const LOOK_NAMES = ['Plastic', 'Clay', 'Metal', 'Glass', 'Jelly'];
export const COLOURS = ['#ff4d3d', '#ffc928', '#23c58a', '#2aa8ff', '#8b5cf6', '#ff5fa8', '#f4f1ea', '#23252b'];
export const COLOUR_NAMES = ['Tomato', 'Sunflower', 'Mint', 'Sky', 'Grape', 'Bubblegum', 'Milk', 'Liquorice'];

// ---------- drawing -> shape ----------

/**
 * Poisson solve inside a silhouette. `cover` is G*G coverage values 0..255.
 * Returns P = (half-thickness in cells)^2, so a circle of radius R peaks at R^2 and inflates to a sphere.
 * Partly covered edge cells count partly, which keeps the outline smooth.
 */
export function poisson(cover, G) {
  const P = new Float32Array(G * G), out = new Float32Array(G * G);
  for (let it = 0; it < 300; it++)
    for (let y = 1; y < G - 1; y++)
      for (let x = 1, i = y * G + 1; x < G - 1; x++, i++)
        if (cover[i]) P[i] += 1.9 * (((P[i - 1] + P[i + 1] + P[i - G] + P[i + G]) / 4 + 1) * cover[i] / 255 - P[i]);
  for (let y = 1; y < G - 1; y++)
    for (let x = 1, i = y * G + 1; x < G - 1; x++, i++)
      out[i] = (P[i] * 4 + (P[i - 1] + P[i + 1] + P[i - G] + P[i + G]) * 2 + P[i - G - 1] + P[i - G + 1] + P[i + G - 1] + P[i + G + 1]) / 16;
  return out;
}

/** A stroke whose ends meet is a closed shape and gets filled. `size` is the larger side of the whole drawing. */
export const isClosed = (s, size) => s.length > 2 && Math.hypot(s[0][0] - s[s.length - 1][0], s[0][1] - s[s.length - 1][1]) < 0.25 * size;

/** Is the point inside the closed outline? (even-odd rule) */
export function insideOutline(p, outline) {
  let inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[i], b = outline[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/**
 * Details drawn on top of a shape (eyes, a smile, a window) rather than part of its outline: strokes that lie
 * mostly inside another, clearly larger, closed stroke. Returns a Map from each detail stroke to the shape it sits on.
 * These would vanish into the silhouette, so the toy keeps them as markings.
 */
export function findDetails(strokes) {
  const all = strokes.flat(), xs = all.map(p => p[0]), ys = all.map(p => p[1]);
  const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const area = s => (Math.max(...s.map(p => p[0])) - Math.min(...s.map(p => p[0]))) * (Math.max(...s.map(p => p[1])) - Math.min(...s.map(p => p[1])));
  const shapes = strokes.filter(s => isClosed(s, size)).map(s => ({ s, area: area(s) })).sort((a, b) => a.area - b.area);
  const details = new Map();
  for (const s of strokes) {
    const mine = area(s);
    for (const shape of shapes) {                      // smallest shape that holds it: an eye sits on the face, not on the whole body
      if (shape.s === s || shape.area < mine * 1.5) continue;
      if (s.filter(p => insideOutline(p, shape.s)).length >= 0.7 * s.length) { details.set(s, shape.s); break; }
    }
  }
  return details;
}

/** Merge a triangle soup (coordinates in a -1..1 box) into one connected, indexed skin. */
export function weld(soup) {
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

/** Taubin smoothing: irons out a staircase without shrinking the shape. `pause` lets the caller yield between slices. */
export async function smooth(pos, idx, rounds = 12, pause) {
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
    if (pause && r % 8 === 7) await pause();
  }
}

/**
 * A drawing is a vehicle when it has at least two round, closed strokes side by side along its bottom,
 * plus something else for a body. Returns those wheels ({ s, cx, cy, r }), or null.
 */
export function findWheels(strokes) {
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
    if (closed && wobble < 0.22 && bw / bh > 0.65 && bw / bh < 1.55 && r > Math.min(8, 0.02 * width) && r < 0.3 * width && cy > top + 0.5 * height) round.push({ s, cx, cy, r });
  }
  if (round.length < 2 || round.length === strokes.length) return null;
  const floor = Math.max(...round.map(w => w.cy + w.r));
  const wheels = round.filter(w => floor - (w.cy + w.r) < w.r * 0.8).sort((a, b) => a.cx - b.cx);   // bottoms level with each other
  for (let i = 1; i < wheels.length; i++)
    if (wheels[i].cx - wheels[i - 1].cx < (wheels[i].r + wheels[i - 1].r) * 0.8) return null;       // stacked, not side by side
  return wheels.length >= 2 ? wheels : null;
}

// ---------- physics ----------

/** The moving state of one toy. x is its centre; `floor` is the screen y it stands on; z is its height above that. */
export function makeBody({ x, floor, w, h, vehicle = false, lane = 0, dir }) {
  return { x, px: x, floor, ground: floor, w, h, vehicle, lane, dir: dir ?? (vehicle ? 1 : Math.random() < 0.5 ? -1 : 1),
    jump: Math.sqrt(2 * GRAVITY * clamp(0.45 * h, 40, 170)), vx: 0, z: 0, vz: 0, slide: 0, s: 0, sv: 0, tilt: 0, spin: 0, spinV: 0, roll: 0,
    rest: 0.7, age: 0, bump: 0, stall: 0, lastX: x, held: false, ledge: null, thrownAt: -Infinity };
}

/** Step off a real edge: keep the feet where they are, but measure height from the toy's own floor again. */
export function leaveLedge(t) {
  if (!t.ledge) return;
  t.z = Math.max(0, t.z + t.floor - t.ground);
  t.ground = t.floor;
  t.ledge = null;
}

/**
 * Advance one toy. world = { W, H, gx, gy, ledges }: screen size, which way is down (gx sideways -1..1,
 * gy downwards 0..1, from the phone's tilt) and real edges seen by the camera. `on` gets thud(hit) and ledge(t, L).
 */
export function stepPhysics(t, dt, world, on = {}) {
  const { W, H, gx = 0, gy = 1, ledges = [] } = world;
  t.age += dt; t.bump -= dt;
  if (t.floor > H - 4) t.floor = H - 4;              // screen got shorter (phone rotated): stay on it
  if (t.ledge) {                                     // standing on a real edge: follow it, fall when it ends or vanishes
    const L = t.ledge;
    if (L.dead || t.held || t.x < L.x0 - t.w * 0.25 || t.x > L.x1 + t.w * 0.25) leaveLedge(t);
    else t.ground = L.y;
  } else t.ground = t.floor;
  const half = Math.min(t.w / 2, W / 2);

  if (t.held) {                                      // carried by a finger: the pointer handlers set position
    t.vx *= 0.8; t.vz *= 0.8;                        // its speed (used when it bumps others) fades if the finger stops
  } else if (t.z > 0 || t.vz > 0) {                  // in the air
    const feetBefore = t.ground - t.z;
    t.vx += GRAVITY * gx * dt; t.vz -= GRAVITY * gy * dt;
    t.z += t.vz * dt; t.x += t.vx * dt;
    if (t.x < half) { t.x = half; t.vx = Math.abs(t.vx) * 0.6; }
    if (t.x > W - half) { t.x = W - half; t.vx = -Math.abs(t.vx) * 0.6; }
    // half off the top of the screen and higher than its own hop: bounce back, never gone for long.
    // (A toy taller than the screen, or on an edge near the top, must still be able to hop.)
    if (t.vz > 0 && t.ground - t.z - t.h / 2 < 0 && t.z > t.jump * t.jump / (2 * GRAVITY)) t.vz *= -0.5;
    if (t.vz < 0 && !t.ledge) {                      // falling: did the feet just pass a real edge?
      const feet = t.ground - t.z;
      for (const L of ledges)
        if (L.solid && L.y < t.floor - 24 && feetBefore <= L.y && feet >= L.y && t.x >= L.x0 && t.x <= L.x1) {
          t.ledge = L; t.ground = L.y; t.z = 0;
          t.rest = 0.25 + Math.random() * 0.5;       // rest here like after any landing, however gently it was caught
          on.ledge?.(t, L);
          break;
        }
    }
    if (t.z <= 0) {                                  // landed
      const hit = -t.vz;
      t.z = 0;
      t.sv -= Math.min(8, hit / 165);                // squash
      if (Math.abs(t.vx) > 20) t.dir = Math.sign(t.vx);
      if (hit > t.jump * 1.25) { on.thud?.(hit); t.vz = hit * 0.36; t.vx *= 0.7; }   // dropped or thrown: bounce
      else {
        t.vz = 0; t.vx = 0;
        // A toy squeezed against something is nudged up a hair every frame and "lands" again. Only a real landing
        // starts a new rest; otherwise the rest keeps counting, or the toy would never hop free.
        if (hit > 60) t.rest = 0.25 + Math.random() * 0.5;
        else if (!t.vehicle && (t.rest -= dt) <= 0) { t.vz = t.jump; t.vx = t.dir * SPEED; }
      }
    }
  } else {                                           // on the ground
    t.slide = (t.slide + GRAVITY * gx * 0.6 * dt) * Math.exp(-3 * dt);   // a tilted phone makes everything slide downhill
    if (Math.abs(gx) > 0.15) t.dir = Math.sign(gx);
    if (t.vehicle) {                                 // driving: it goes the way it faces, so a U-turn slows, swings round and pulls away
      // at a wall it turns back, unless the phone is tilted that way: then it parks against the downhill wall
      if (Math.abs(gx) <= 0.15) { if (t.x <= half + 4) t.dir = 1; else if (t.x >= W - half - 4) t.dir = -1; }
      const from = t.x;
      t.x = clamp(t.x + (DRIVE * Math.cos(t.spin) + t.slide) * dt, half, W - half);
      // its real speed: against a wall that is zero, so it does not shove other toys. Capped at its own drive speed,
      // so sliding downhill on a tilted phone does not count as ramming whatever it touches.
      t.vx = dt > 0 ? clamp((t.x - from) / dt, -DRIVE, DRIVE) : 0;
      // Blocked: it has not got 12 px away from where it last made progress (a toy in its way pushes it back every
      // frame). After 0.8 s of that, turn round. Measured in distance and seconds, not per frame, so it works at any
      // frame rate. At a wall the rule above already decides, and a tilted phone parks it on purpose.
      if (Math.abs(gx) > 0.15 || Math.abs(t.x - t.lastX) > 12) { t.lastX = t.x; t.stall = 0; }
      else if ((t.stall += dt) > 0.8) { t.stall = 0; if (t.x > half + 4 && t.x < W - half - 4) t.dir = -t.dir; }
      if (Math.random() < dt * 3) t.sv -= 1 + Math.random() * 1.6;   // bumps in the road
    } else {
      t.x = clamp(t.x + t.slide * dt, half, W - half);
      if ((t.rest -= dt) <= 0) {                     // time for the next hop
        if (t.x < half + 30) t.dir = 1; else if (t.x > W - half - 30) t.dir = -1;
        t.vz = t.jump; t.vx = t.dir * SPEED;
      }
    }
  }

  t.sv += (-300 * t.s - 14 * t.sv) * dt;             // squash-and-stretch spring
  t.s = clamp(t.s + t.sv * dt, -0.4, 0.4);
  const airborne = !t.held && t.z > 0;
  const lean = airborne ? -0.18 * Math.sign(t.vx) * clamp(t.vz / t.jump, -1.5, 1.5) : 0;
  t.tilt += (lean - t.tilt) * Math.min(1, 12 * dt);
  t.spin += t.spinV * dt;
  t.spinV *= Math.exp(-2.2 * dt);
  if (Math.abs(t.spinV) < 1.5) {                     // settle: toys face front, vehicles face the way they are heading
    const home = t.vehicle && t.dir < 0 ? Math.PI : 0;
    t.spin += (home + Math.round((t.spin - home) / TAU) * TAU - t.spin) * Math.min(1, 5 * dt);
  }
  t.roll += (t.x - t.px) * Math.cos(t.spin);         // distance travelled nose-first: turns the wheels, also while carried
  t.px = t.x;
}

/** Toys bump into each other. Each is treated as a ball; a carried toy pushes others but is not pushed. */
export function collide(things, on = {}) {
  // ponytail: checks every pair, fine for five toys; needs a grid if that number grows a lot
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
      for (const t of [a, b]) if (!t.held) { t.vx = clamp(t.vx, -MAX_SPEED, MAX_SPEED); t.vz = clamp(t.vz, -MAX_SPEED, MAX_SPEED); }
      for (const t of [a, b]) {
        if (t.held) continue;
        // knocked sideways: head that way from now on. Not a driving vehicle: its heading is its own (see the stall rule)
        if (Math.abs(t.vx) > 20 && !(t.vehicle && t.z <= 0)) t.dir = Math.sign(t.vx);
        if (t.z <= 0 && t.vz <= 0) { t.vz = 0; if (!t.vehicle) t.vx = 0; }   // cannot be knocked into the floor
        if (t.bump > 0) continue;                    // still pressed together: one wobble per bump, not one per frame
        t.bump = 0.3;
        t.sv -= Math.min(4, -closing / 300);
        t.spinV += t.vx * 0.003;
      }
      on.bump?.(-closing, a, b);
    }
}

// ---------- the phone's tilt ----------

/**
 * Which way is "down" on the screen, from the phone's orientation sensor (beta, gamma in degrees) and how the
 * screen is rotated (0, 90, 180, 270). gx: sideways pull -1..1. gy: downward pull, never below 0.35 so toys
 * still fall when the phone lies flat, and full strength at a normal holding angle.
 */
export function tiltToGravity(beta, gamma, angle = 0) {
  const b = beta * Math.PI / 180, g = gamma * Math.PI / 180, a = angle * Math.PI / 180;
  const dx = Math.cos(b) * Math.sin(g), dyUp = -Math.sin(b);          // gravity in the phone's own frame, y towards its top
  const sx = dx * Math.cos(a) - dyUp * Math.sin(a), syUp = dx * Math.sin(a) + dyUp * Math.cos(a);
  return { gx: clamp(sx, -1, 1), gy: clamp(-syUp / 0.75, 0.35, 1) };
}

// ---------- real edges in the camera picture ----------

/**
 * Long, strong horizontal edges (a table edge, a shelf) in a small greyscale picture (w*h values 0..255).
 * Returns up to `max` of them as { y, x0, x1, score } in the picture's own pixels, strongest first.
 */
export function findLedges(gray, w, h, { threshold = 26, minRun = 0.3, max = 5 } = {}) {
  const found = [], need = Math.round(w * minRun);
  for (let y = 2; y < h - 2; y++) {
    let start = -1, sum = 0, sign = 0, gap = 0;
    const close = end => {
      if (start >= 0 && end - start >= need) found.push({ y, x0: start, x1: end, score: sum });
      start = -1; sum = 0; sign = 0; gap = 0;
    };
    for (let x = 0; x < w; x++) {
      const d = (gray[(y + 1) * w + x] + gray[(y + 2) * w + x] - gray[(y - 1) * w + x] - gray[(y - 2) * w + x]) / 2;
      const s = Math.sign(d);
      if (Math.abs(d) >= threshold && (sign === 0 || s === sign)) {
        if (start < 0) start = x;
        sign = s; sum += Math.abs(d); gap = 0;
      } else if (start >= 0 && ++gap > 2) close(x - gap);   // small breaks in the edge are forgiven
    }
    close(w - 1 - gap);
  }
  found.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const f of found) {                           // one line per edge: drop weaker neighbours a few rows away
    if (kept.length >= max) break;
    if (!kept.some(k => Math.abs(k.y - f.y) <= 4 && Math.min(k.x1, f.x1) - Math.max(k.x0, f.x0) > 0)) kept.push(f);
  }
  return kept;
}

/**
 * Keep a steady list of edges across detections (screen pixels). An edge only becomes `solid` once it has been
 * seen twice, follows the picture when the phone moves a little, and is marked `dead` after three misses.
 */
export function trackLedges(known, seen, tolerance = 16) {
  const fresh = [...seen];
  for (const k of known) {
    const i = fresh.findIndex(f => Math.abs(f.y - k.y) <= tolerance && Math.min(k.x1, f.x1) - Math.max(k.x0, f.x0) > 0.5 * Math.min(k.x1 - k.x0, f.x1 - f.x0));
    if (i < 0) { if (++k.missed > 2) k.dead = true; continue; }
    const f = fresh.splice(i, 1)[0];
    k.y += (f.y - k.y) * 0.5; k.x0 += (f.x0 - k.x0) * 0.5; k.x1 += (f.x1 - k.x1) * 0.5;
    k.missed = 0;
    k.solid = ++k.age >= 2;
  }
  const alive = known.filter(k => !k.dead);
  for (const f of fresh) alive.push({ y: f.y, x0: f.x0, x1: f.x1, age: 0, missed: 0, solid: false, dead: false });
  return alive;
}

// ---------- a toy as a short piece of text: for the shelf on this device, and for share links ----------

export const MAX_STROKES = 48;                        // 48 strokes of 80 points still fit decodeToy's size limit
const MAX_POINTS = 80;

/** Which points to keep (Ramer-Douglas-Peucker): 1 for points further than `eps` from the straight run between kept neighbours. */
function keepers(pts, eps) {
  const keep = new Uint8Array(pts.length), stack = [[0, pts.length - 1]];
  keep[0] = keep[pts.length - 1] = 1;
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = pts[a][0], ay = pts[a][1], dx = pts[b][0] - ax, dy = pts[b][1] - ay, len2 = dx * dx + dy * dy;
    let far = -1, most = eps;
    for (let i = a + 1; i < b; i++) {
      // distance to the run itself, not to the endless line through it: a stroke that goes out and comes back
      // keeps its tip, and a closed loop (which starts and ends on one spot) is measured from that spot
      const u = len2 < 1e-9 ? 0 : clamp(((pts[i][0] - ax) * dx + (pts[i][1] - ay) * dy) / len2, 0, 1);
      const d = Math.hypot(pts[i][0] - ax - u * dx, pts[i][1] - ay - u * dy);
      if (d > most) { most = d; far = i; }
    }
    if (far >= 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  return keep;
}
/** Fewer points, same shape. A hand-drawn circle of 200 points comes out as a couple of dozen. */
export function simplify(pts, eps) {
  const keep = keepers(pts, eps);
  return pts.filter((_, i) => keep[i]);
}

/** strokes: arrays of [x, y] with .col (a colour from COLOURS). Returns URL-safe text. */
export function encodeToy({ look, strokes }) {
  strokes = strokes.filter(s => s.length > 1).slice(0, MAX_STROKES);
  const pts = strokes.flat();
  const x0 = Math.min(...pts.map(p => p[0])), y0 = Math.min(...pts.map(p => p[1]));
  const w = Math.max(1, Math.max(...pts.map(p => p[0])) - x0), h = Math.max(1, Math.max(...pts.map(p => p[1])) - y0);
  const bytes = [1, Math.max(0, LOOK_NAMES.indexOf(look)), strokes.length, Math.min(65535, Math.round(w)) >> 8, Math.round(w) & 255, Math.min(65535, Math.round(h)) >> 8, Math.round(h) & 255];
  for (const s of strokes) {
    const q = s.map(p => [Math.round((p[0] - x0) / w * 255), Math.round((p[1] - y0) / h * 255)]);   // 0..255 inside the drawing
    const keep = keepers(q, 0.6);
    if (keep.reduce((n, k) => n + k, 0) < 12 && q.length >= 12)        // few points left: add evenly spaced ones, so a small
      for (let i = 0; i < 12; i++) keep[Math.round(i * (q.length - 1) / 11)] = 1;   // circle stays round enough to count as a wheel
    let pts = q.filter((_, i) => keep[i]);
    if (pts.length > MAX_POINTS) pts = Array.from({ length: MAX_POINTS }, (_, i) => pts[Math.round(i * (pts.length - 1) / (MAX_POINTS - 1))]);
    bytes.push(Math.max(0, COLOURS.indexOf(s.col)), pts.length);
    for (const p of pts) bytes.push(p[0], p[1]);
  }
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The reverse. The text may come from a link someone else made, so every field is checked. Returns null if it is not a toy. */
export function decodeToy(text) {
  let bytes;
  try { bytes = Uint8Array.from(atob(String(text).replace(/-/g, '+').replace(/_/g, '/')), ch => ch.charCodeAt(0)); }
  catch { return null; }
  if (bytes.length < 11 || bytes.length > 8192 || bytes[0] !== 1 || bytes[1] >= LOOK_NAMES.length) return null;
  const count = bytes[2], w = bytes[3] << 8 | bytes[4], h = bytes[5] << 8 | bytes[6];
  if (count < 1 || count > MAX_STROKES || w < 1 || h < 1) return null;   // w and h are two bytes each, so at most 65535
  const strokes = [];
  let i = 7;
  for (let s = 0; s < count; s++) {
    const c = bytes[i], n = bytes[i + 1];
    if (c === undefined || c >= COLOURS.length || n < 2 || n > MAX_POINTS || i + 2 + n * 2 > bytes.length) return null;
    const stroke = [];
    for (let k = 0; k < n; k++) stroke.push([bytes[i + 2 + k * 2] / 255 * w, bytes[i + 3 + k * 2] / 255 * h]);
    strokes.push(Object.assign(stroke, { c: COLOURS[c] }));
    i += 2 + n * 2;
  }
  return i === bytes.length ? { look: LOOK_NAMES[bytes[1]], w, h, strokes } : null;
}

// ---------- small things to try ----------

/** Each prompt is finished by something that happens in the app. `needs` names a capability the device must have. */
export const PROMPTS = [
  { id: 'wheels', text: 'Draw something with two wheels', done: e => e.type === 'made' && e.wheels >= 2 },
  { id: 'colours', text: 'Use three ink colours in one toy', done: e => e.type === 'made' && e.colours >= 3 },
  { id: 'bump', text: 'Throw one toy into another', done: e => e.type === 'bump' && e.speed > 500 },
  { id: 'tilt', text: 'Tilt your phone to slide a toy', needs: 'tilt', done: e => e.type === 'slide' },
  { id: 'glass', text: 'Make a glass toy', done: e => e.type === 'made' && e.look === 'Glass' },
  { id: 'ledge', text: 'Drop a toy onto a real edge, like a table', needs: 'ledges', done: e => e.type === 'ledge' },
  { id: 'five', text: 'Get five toys on screen at once', done: e => e.type === 'made' && e.count >= 5 },
];
/** The first prompt not yet finished that this device can do, or null when none are left. */
export function nextPrompt(doneIds, can = {}) {
  return PROMPTS.find(p => !doneIds.includes(p.id) && (!p.needs || can[p.needs])) || null;
}
