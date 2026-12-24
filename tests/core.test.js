// Run with: npm test   (or: node --test)
import test from 'node:test';
import assert from 'node:assert/strict';
import { findDetails, insideOutline, isClosed, simplify, poisson, weld, smooth, findWheels, makeBody, stepPhysics, leaveLedge, collide, tiltToGravity,
  findLedges, trackLedges, encodeToy, decodeToy, nextPrompt, PROMPTS, COLOURS, GRAVITY } from '../core.js';

const pen = (pts, col) => Object.assign(pts, { col, c: col });
const ring = (cx, cy, r, col = COLOURS[0], n = 40) => pen(Array.from({ length: n + 1 }, (_, i) => [cx + r * Math.cos(i * 2 * Math.PI / n), cy + r * Math.sin(i * 2 * Math.PI / n)]), col);
const box = (x0, y0, x1, y1, col = COLOURS[1]) => pen([[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]], col);
const world = (extra = {}) => ({ W: 800, H: 600, gx: 0, gy: 1, ledges: [], ...extra });
const run = (t, seconds, w, on) => { for (let i = 0; i < seconds * 120; i++) stepPhysics(t, 1 / 120, w, on); };

test('poisson: a disc inflates to a half-sphere', () => {
  const G = 64, R = 20, cover = new Uint8Array(G * G);
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) if (Math.hypot(x - 32, y - 32) <= R) cover[y * G + x] = 255;
  const P = poisson(cover, G);
  const peak = Math.sqrt(Math.max(...P));
  assert.ok(Math.abs(peak - R) < 2.5, `peak height ${peak} should be about ${R}`);
  assert.equal(P[0], 0);
});

test('weld: shared corners become one vertex', () => {
  const { pos, index } = weld(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]));
  assert.equal(pos.length / 3, 4);
  assert.deepEqual([...index], [0, 1, 2, 1, 3, 2]);
});

test('smooth: keeps a closed shape finite and about the same size', async () => {
  const pos = new Float32Array([1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1]);
  const idx = new Uint32Array([0, 2, 4, 2, 1, 4, 1, 3, 4, 3, 0, 4, 2, 0, 5, 1, 2, 5, 3, 1, 5, 0, 3, 5]);
  await smooth(pos, idx, 4);
  for (const v of pos) assert.ok(Number.isFinite(v) && Math.abs(v) < 2);
  assert.ok(Math.abs(pos[0]) > 0.3, 'did not collapse');
});

test('findWheels: a car has two, a snowman, a face and a unicycle have none', () => {
  const car = [box(100, 100, 400, 200), ring(170, 220, 40), ring(330, 220, 40)];
  const wheels = findWheels(car);
  assert.equal(wheels.length, 2);
  assert.ok(wheels[0].cx < wheels[1].cx && Math.abs(wheels[0].r - 40) < 3);
  assert.equal(findWheels([ring(300, 400, 90), ring(300, 270, 60)]), null, 'snowman: circles are stacked');
  assert.equal(findWheels([ring(300, 300, 100), ring(265, 275, 13), ring(335, 275, 13)]), null, 'face: eyes are in the top half');
  assert.equal(findWheels([box(100, 100, 400, 200), ring(250, 220, 40)]), null, 'one wheel is not a vehicle');
  assert.equal(findWheels([ring(170, 220, 40), ring(330, 220, 40)]), null, 'wheels need a body');
});

test('physics: a toy hops, comes back down, and stays on screen', () => {
  const t = makeBody({ x: 400, floor: 500, w: 100, h: 100 }), w = world();
  let top = 0;
  for (let i = 0; i < 20 * 120; i++) { stepPhysics(t, 1 / 120, w); top = Math.max(top, t.z); assert.ok(t.z >= 0 && t.x >= 50 && t.x <= 750); }
  assert.ok(top > 30 && top < 200, `hop height ${top}`);
});

test('physics: a thrown toy bounces off walls and the floor, then settles', () => {
  const t = makeBody({ x: 400, floor: 500, w: 100, h: 100 }), hits = [];
  Object.assign(t, { z: 300, vx: 2000, vz: 500 });
  run(t, 0.6, world(), { thud: h => hits.push(h) });
  assert.ok(t.x <= 750);
  run(t, 3, world(), { thud: h => hits.push(h) });
  assert.ok(hits.length >= 1, 'a hard landing makes a thud');
  assert.ok(t.z < 200);
});

test('physics: a vehicle drives, turns round at the wall and its wheels roll', () => {
  const t = makeBody({ x: 400, floor: 500, w: 200, h: 100, vehicle: true }), w = world();
  run(t, 1, w);
  assert.ok(t.x > 500 && t.roll > 100 && t.z === 0);
  run(t, 2, w);
  assert.equal(t.dir, -1);
  assert.ok(Math.abs(Math.cos(t.spin) + 1) < 0.05, 'faces left after the U-turn');
});

test('physics: tilting the phone slides toys downhill and weakens gravity when it lies flat', () => {
  const t = makeBody({ x: 400, floor: 500, w: 100, h: 100, dir: 1 });
  t.rest = 99;                                           // no hopping during this test
  run(t, 1, world({ gx: 0.5 }));
  assert.ok(t.x > 450, `slid to ${t.x}`);
  const a = makeBody({ x: 400, floor: 500, w: 100, h: 100 }), b = makeBody({ x: 400, floor: 500, w: 100, h: 100 });
  a.z = b.z = 300; a.rest = b.rest = 99;
  run(a, 0.3, world({ gy: 1 })); run(b, 0.3, world({ gy: 0.35 }));
  assert.ok(b.z > a.z + 20, 'falls slower when gravity points into the screen');
});

test('physics: a falling toy lands on a real edge, follows it, and falls off its end', () => {
  const L = { y: 300, x0: 300, x1: 500, solid: true, dead: false };
  const t = makeBody({ x: 400, floor: 550, w: 60, h: 60 });
  let landed = 0;
  t.z = 400; t.rest = 99;
  for (let i = 0; i < 240 && !t.ledge; i++) stepPhysics(t, 1 / 120, world({ ledges: [L] }), { ledge: () => landed++ });
  t.rest = 99; t.vz = 0; t.z = 0;                        // landing picks a random rest before the next hop: hold it still for the checks below
  assert.equal(landed, 1);
  assert.equal(t.ledge, L);
  assert.equal(t.ground, 300);
  L.y = 320; run(t, 0.05, world({ ledges: [L] }));
  assert.equal(t.ground, 320, 'follows the edge when the picture moves');
  t.x = 600; t.z = 0; t.vz = 0; run(t, 0.05, world({ ledges: [L] }));
  assert.equal(t.ledge, null);
  assert.ok(t.z > 150, 'now high above its own floor, so it falls');
  const u = makeBody({ x: 400, floor: 550, w: 60, h: 60 });
  u.z = 400; u.rest = 99;
  run(u, 2, world({ ledges: [{ ...L, solid: false }] }));
  assert.equal(u.ledge, null, 'an edge seen only once is ignored');
});

test('leaveLedge keeps the feet where they are', () => {
  const t = makeBody({ x: 0, floor: 500, w: 50, h: 50 });
  t.ledge = {}; t.ground = 300; t.z = 20;
  leaveLedge(t);
  assert.equal(t.ground - t.z, 280);
});

test('collide: toys push apart and bounce; a carried toy is not moved', () => {
  const a = makeBody({ x: 380, floor: 500, w: 100, h: 100 }), b = makeBody({ x: 420, floor: 500, w: 100, h: 100 });
  a.age = b.age = 1; a.z = b.z = 100; a.vx = 300; b.vx = -300;
  let speed = 0;
  collide([a, b], { bump: s => { speed = s; } });
  assert.ok(a.vx < 0 && b.vx > 0 && b.x - a.x > 40);
  assert.ok(Math.abs(speed - 600) < 1);
  const c = makeBody({ x: 380, floor: 500, w: 100, h: 100 }), d = makeBody({ x: 420, floor: 500, w: 100, h: 100 });
  c.age = d.age = 1; c.held = true; c.vx = 400;
  collide([c, d]);
  assert.equal(c.x, 380);
  assert.ok(d.x > 420 && d.dir === 1);
});

test('tiltToGravity: upright, flat, rolled, and landscape', () => {
  const near = (v, want) => assert.ok(Math.abs(v - want) < 0.02, `${v} should be about ${want}`);
  let g = tiltToGravity(90, 0); near(g.gx, 0); near(g.gy, 1);
  g = tiltToGravity(0, 0); near(g.gx, 0); near(g.gy, 0.35);
  g = tiltToGravity(60, 30); assert.ok(g.gx > 0.2 && g.gy > 0.9, 'right side lower: pull to the right');
  g = tiltToGravity(60, -30); assert.ok(g.gx < -0.2);
  g = tiltToGravity(0, -90, 90); near(g.gx, 0); near(g.gy, 1);   // held sideways, top of the phone pointing left
  assert.equal(GRAVITY, 1800);
});

test('findLedges: finds a long table edge, ignores short edges and plain noise', () => {
  const w = 80, h = 120, img = new Uint8Array(w * h).fill(60);
  for (let y = 70; y < h; y++) for (let x = 10; x < 70; x++) img[y * w + x] = 190;   // a bright table from row 70 down
  for (let y = 20; y < 30; y++) for (let x = 30; x < 40; x++) img[y * w + x] = 230;   // a small bright box
  const found = findLedges(img, w, h);
  assert.equal(found.length, 1);
  assert.ok(Math.abs(found[0].y - 69) <= 2 && found[0].x0 <= 12 && found[0].x1 >= 67, JSON.stringify(found[0]));
  let seed = 7;
  const noise = Uint8Array.from({ length: w * h }, () => 100 + ((seed = seed * 16807 % 2147483647) % 30));
  assert.equal(findLedges(noise, w, h).length, 0);
});

test('trackLedges: solid after two sightings, follows movement, gone after three misses', () => {
  let known = trackLedges([], [{ y: 300, x0: 100, x1: 400 }]);
  assert.equal(known[0].solid, false);
  known = trackLedges(known, [{ y: 304, x0: 100, x1: 400 }]);
  known = trackLedges(known, [{ y: 308, x0: 100, x1: 400 }]);
  assert.equal(known.length, 1);
  assert.ok(known[0].solid && known[0].y > 300 && known[0].y <= 308);
  const edge = known[0];
  for (let i = 0; i < 3; i++) known = trackLedges(known, []);
  assert.ok(edge.dead);
  assert.equal(known.length, 0);
});

test('toy text: survives a round trip, and rejects anything that is not a toy', () => {
  const strokes = [pen(Array.from({ length: 200 }, (_, i) => [50 + i, 80 + 40 * Math.sin(i / 20)]), COLOURS[3]), ring(120, 300, 60, COLOURS[7])];
  const text = encodeToy({ look: 'Glass', strokes });
  assert.match(text, /^[A-Za-z0-9_-]+$/);
  assert.ok(text.length < 260, `text is ${text.length} characters`);
  const toy = decodeToy(text);
  assert.equal(toy.look, 'Glass');
  assert.equal(toy.strokes.length, 2);
  assert.equal(toy.strokes[0].c, COLOURS[3]);
  assert.equal(toy.strokes[1].c, COLOURS[7]);
  assert.ok(toy.strokes[0].length < 60 && toy.strokes[1].length >= 12, 'strokes are thinned, circles stay round');
  assert.ok(Math.abs(toy.w - 199) <= 1 && Math.abs(toy.h - 320) <= 1);
  const first = toy.strokes[0][0], last = toy.strokes[0].at(-1);
  assert.ok(Math.abs(first[0]) < 1.5 && Math.abs(last[0] - 199) < 1.5, 'ends are kept');
  const toLine = (p, a, b) => {                          // distance from a point to a line segment
    const dx = b[0] - a[0], dy = b[1] - a[1], u = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p[0] - a[0] - u * dx, p[1] - a[1] - u * dy);
  };
  strokes.forEach((drawn, k) => {
    const kept = toy.strokes[k];
    for (const p of drawn) {                             // every drawn point lies within about 2 px of the saved outline
      const q = [p[0] - 50, p[1] - 40];
      assert.ok(Math.min(...kept.slice(1).map((b, i) => toLine(q, kept[i], b))) < 2.2, `stroke ${k} drifted`);
    }
  });
  assert.equal(encodeToy({ look: toy.look, strokes: toy.strokes.map(s => pen(s, s.c)) }), text, 'stable when saved again');
  for (const bad of ['', 'hello', '!!!', text.slice(0, -6), text + 'AAAA', 'AQ', null, undefined, 'A'.repeat(20000)])
    assert.equal(decodeToy(bad), null, `should reject ${String(bad).slice(0, 12)}`);
  const wrongVersion = 'Ag' + text.slice(2);
  assert.equal(decodeToy(wrongVersion), null);
});

test('prompts: offered in order, skipping what the device cannot do', () => {
  assert.equal(nextPrompt([]).id, 'wheels');
  assert.equal(nextPrompt(['wheels', 'colours', 'bump']).id, 'glass', 'no tilt sensor: skip the tilt prompt');
  assert.equal(nextPrompt(['wheels', 'colours', 'bump'], { tilt: true }).id, 'tilt');
  assert.equal(nextPrompt(PROMPTS.map(p => p.id), { tilt: true, ledges: true }), null);
  assert.ok(PROMPTS.find(p => p.id === 'wheels').done({ type: 'made', wheels: 2 }));
  assert.ok(!PROMPTS.find(p => p.id === 'bump').done({ type: 'bump', speed: 100 }));
});

// ---- regressions from the bug review ----

test('physics: a vehicle tilted into a wall parks there, it does not shimmy', () => {
  const t = makeBody({ x: 600, floor: 500, w: 200, h: 100, vehicle: true }), w = world({ gx: 0.3 });
  let flips = 0, dir = t.dir;
  for (let i = 0; i < 30 * 120; i++) { stepPhysics(t, 1 / 120, w); if (t.dir !== dir) { flips++; dir = t.dir; } }
  assert.ok(flips <= 1, `changed direction ${flips} times`);
  assert.equal(t.x, 700, 'resting against the downhill wall');
  assert.ok(Math.abs(Math.cos(t.spin) - 1) < 0.05, 'facing downhill');
});

test('toy text: thirty strokes and a very wide drawing both survive', () => {
  const many = Array.from({ length: 30 }, (_, i) => pen([[i * 10, 0], [i * 10 + 5, 50], [i * 10, 100]], COLOURS[i % 8]));
  const toy = decodeToy(encodeToy({ look: 'Clay', strokes: many }));
  assert.equal(toy.strokes.length, 30);
  assert.equal(toy.strokes[29].c, COLOURS[29 % 8]);
  const wide = decodeToy(encodeToy({ look: 'Clay', strokes: [pen([[0, 0], [5000, 20], [0, 40]], COLOURS[0])] }));
  assert.ok(wide && Math.abs(wide.w - 5000) <= 1, 'a drawing wider than 4000 px can still be read back');
});

test('simplify: straight runs collapse, corners and closed loops survive', () => {
  const line = Array.from({ length: 50 }, (_, i) => [i, 0]);
  assert.deepEqual(simplify(line, 0.5), [[0, 0], [49, 0]]);
  const corner = [...line, ...Array.from({ length: 50 }, (_, i) => [49, i + 1])];
  assert.deepEqual(simplify(corner, 0.5), [[0, 0], [49, 0], [49, 50]]);
  const loop = ring(100, 100, 80, COLOURS[0], 200);
  const fewer = simplify(loop, 0.6);
  assert.ok(fewer.length > 12 && fewer.length < 60, `${fewer.length} points`);
  assert.deepEqual(fewer[0], loop[0]);
  assert.deepEqual(fewer.at(-1), loop.at(-1));
  assert.deepEqual(simplify([[1, 1], [2, 2]], 5), [[1, 1], [2, 2]], 'two points are left alone');
});

test('a saved car is still a car: wheels survive being thinned', () => {
  const car = [box(100, 100, 400, 200), ring(170, 220, 30, COLOURS[7], 120), ring(330, 220, 30, COLOURS[7], 120)];
  const back = decodeToy(encodeToy({ look: 'Plastic', strokes: car }));
  assert.equal(findWheels(back.strokes)?.length, 2);
});

test('physics: a vehicle held against a wall by tilt reports no speed', () => {
  const t = makeBody({ x: 600, floor: 500, w: 200, h: 100, vehicle: true });
  run(t, 5, world({ gx: 0.3 }));
  assert.equal(t.vx, 0);
});

// ---- regressions from the second review ----

test('physics: a vehicle never stays pinned with a toy against a wall', () => {
  let seed = 4242;
  const realRandom = Math.random;
  Math.random = () => (seed = seed * 16807 % 2147483647) / 2147483647;     // repeatable
  try {
    for (let r = 0; r < 12; r++) {
      const w = world({ W: [390, 844, 1280][r % 3], H: 600 });
      const things = [makeBody({ x: w.W / 2, floor: 500, w: 180, h: 90, vehicle: true })];
      for (let i = 0; i < 2 + r % 3; i++) things.push(makeBody({ x: 60 + Math.random() * (w.W - 120), floor: 500 - Math.random() * 30, w: 90 + Math.random() * 60, h: 90 + Math.random() * 60 }));
      things.forEach(t => { t.age = 1; });
      let still = 0, longest = 0, lastX = things[0].x;
      for (let f = 0; f < 120 * 60; f++) {
        for (const t of things) stepPhysics(t, 1 / 60, w);
        collide(things);
        still = Math.abs(things[0].x - lastX) < 0.05 ? still + 1 / 60 : 0;
        longest = Math.max(longest, still);
        lastX = things[0].x;
      }
      assert.ok(longest < 10, `run ${r}: the vehicle stood still for ${longest.toFixed(1)} s`);
    }
  } finally { Math.random = realRandom; }
});

test('physics: toys bounce off the top of the screen and bumps cannot launch them into orbit', () => {
  const t = makeBody({ x: 400, floor: 500, w: 80, h: 80 });
  t.vz = 2600; t.z = 1; t.rest = 99;
  let top = Infinity;
  for (let i = 0; i < 600; i++) { stepPhysics(t, 1 / 120, world({ gy: 0.35 })); top = Math.min(top, t.ground - t.z - t.h / 2); }
  assert.ok(top > -80, `went ${-top.toFixed(0)} px above the screen`);
  const a = makeBody({ x: 380, floor: 500, w: 100, h: 100 }), b = makeBody({ x: 420, floor: 500, w: 100, h: 100 });
  a.age = b.age = 1; a.held = true; a.vx = 9000; a.z = b.z = 50;
  collide([a, b]);
  assert.ok(Math.abs(b.vx) <= 2600 && Math.abs(b.vz) <= 2600);
});

test('findWheels: a vehicle shrunk for a small screen is still a vehicle', () => {
  const shrink = k => [box(100 * k, 100 * k, 900 * k, 300 * k), ring(250 * k, 320 * k, 24 * k), ring(750 * k, 320 * k, 24 * k)];
  assert.equal(findWheels(shrink(1))?.length, 2);
  assert.equal(findWheels(shrink(0.28))?.length, 2, 'wheels of radius 7 px on a 224 px wide bus');
});

test('simplify and toy text: a stroke that goes out and comes back keeps its tip', () => {
  const antenna = pen([...Array.from({ length: 60 }, (_, i) => [100, 300 - i * 200 / 59]), ...Array.from({ length: 60 }, (_, i) => [100, 100 + i * 200 / 59])], COLOURS[2]);
  assert.ok(simplify(antenna, 0.6).some(p => p[1] < 101), 'the far end survives simplifying');
  const toy = decodeToy(encodeToy({ look: 'Clay', strokes: [antenna, box(60, 300, 140, 360)] }));
  const tip = Math.min(...toy.strokes[0].map(p => p[1])), base = Math.max(...toy.strokes[0].map(p => p[1]));
  assert.ok(base - tip > 195, `antenna saved ${Math.round(base - tip)} px long, drawn 200`);
});

test('findDetails: eyes and a smile are details of a face; wheels, stacked shapes and lone strokes are not', () => {
  const head = ring(300, 300, 100), eyeL = ring(265, 275, 13), eyeR = ring(335, 275, 13);
  const smile = pen(Array.from({ length: 15 }, (_, i) => [250 + i * 7, 330 + 20 * Math.sin(i * Math.PI / 14)]), COLOURS[0]);
  const face = findDetails([head, eyeL, eyeR, smile]);
  assert.equal(face.size, 3);
  assert.equal(face.get(smile), head);
  assert.ok(!face.has(head));
  assert.ok(insideOutline([300, 300], head) && !insideOutline([450, 300], head));
  assert.ok(isClosed(head, 200) && !isClosed(smile, 200));
  assert.equal(findDetails([box(100, 100, 400, 200), ring(170, 220, 40), ring(330, 220, 40)]).size, 0, 'wheels hang below the body');
  assert.equal(findDetails([ring(300, 400, 90), ring(300, 270, 60)]).size, 0, 'a snowman is two shapes, not a shape with a detail');
  assert.equal(findDetails([head]).size, 0);
  assert.equal(findDetails([smile, pen([[0, 0], [50, 50]], COLOURS[0])]).size, 0, 'nothing closed to sit on');
  const pupil = ring(265, 275, 5);
  assert.equal(findDetails([head, eyeL, pupil]).get(pupil), eyeL, 'a pupil belongs to its eye, the smallest shape that holds it');
});

// ---- regressions from the third review ----

test('physics: two vehicles head-on turn round at any frame rate, steady or not', () => {
  const patterns = [() => 1 / 60, i => i % 2 ? 0.033 : 0.016, i => i % 4 ? 1 / 60 : 2 / 60, i => i % 3 ? 1 / 120 : 1 / 60, i => (0.75 + (i * 37 % 50) / 100) / 60];
  for (const [k, dtOf] of patterns.entries()) {
    const w = world({ W: 1000 });
    const a = makeBody({ x: 300, floor: 500, w: 180, h: 90, vehicle: true, dir: 1 }), b = makeBody({ x: 700, floor: 500, w: 180, h: 90, vehicle: true, dir: -1 });
    b.spin = Math.PI; a.age = b.age = 1;
    let time = 0, met = null, turned = null;
    for (let i = 0; time < 20 && turned === null; i++) {
      const dt = dtOf(i); time += dt;
      stepPhysics(a, dt, w); stepPhysics(b, dt, w); collide([a, b]);
      if (met === null && b.x - a.x < 200) met = time;
      if (met !== null && (a.dir !== 1 || b.dir !== -1)) turned = time - met;
    }
    assert.ok(turned !== null && turned < 4, `frame pattern ${k}: ${turned === null ? 'never turned' : 'turned after ' + turned.toFixed(1) + ' s'}`);
  }
});

test('physics: a lone vehicle never turns round in open space, and one wider than the screen does not twitch', () => {
  const t = makeBody({ x: 500, floor: 500, w: 180, h: 90, vehicle: true, dir: 1 }), w = world({ W: 4000 });
  for (let i = 0; i < 600; i++) stepPhysics(t, i % 3 ? 1 / 120 : 1 / 30, w);
  assert.equal(t.dir, 1);
  const wide = makeBody({ x: 195, floor: 500, w: 390, h: 90, vehicle: true, dir: 1 });
  let flips = 0, dir = wide.dir;
  for (let i = 0; i < 20 * 60; i++) { stepPhysics(wide, 1 / 60, world({ W: 390 })); if (wide.dir !== dir) { flips++; dir = wide.dir; } }
  assert.ok(flips <= 1, `flipped ${flips} times`);
});

test('physics: a vehicle sliding downhill never reports more than its drive speed', () => {
  const t = makeBody({ x: 300, floor: 500, w: 180, h: 90, vehicle: true, dir: 1 });
  let fastest = 0;
  for (let i = 0; i < 300; i++) { stepPhysics(t, 1 / 60, world({ W: 4000, gx: 1 })); fastest = Math.max(fastest, Math.abs(t.vx)); }
  assert.ok(fastest <= 190.001, `reported ${fastest.toFixed(0)}`);
});

test('physics: a toy taller than the screen can still hop, and a soft landing on an edge rests first', () => {
  const tall = makeBody({ x: 400, floor: 380, w: 200, h: 800 });
  let top = 0;
  for (let i = 0; i < 6 * 120; i++) { stepPhysics(tall, 1 / 120, world({ W: 844, H: 390 })); top = Math.max(top, tall.z); }
  assert.ok(top > 100, `hop height ${top.toFixed(0)}`);
  const L = { y: 300, x0: 300, x1: 500, solid: true, dead: false };
  const t = makeBody({ x: 400, floor: 550, w: 60, h: 60 });
  t.z = 250.4; t.vz = -1; t.rest = -5;                    // falling very slowly, already past its rest time, a hair above the edge
  for (let i = 0; i < 12 && !t.ledge; i++) stepPhysics(t, 1 / 120, world({ ledges: [L] }));
  assert.ok(t.ledge === L && t.z === 0 && t.vz === 0 && t.rest > 0.2, 'caught, at rest, and waiting before the next hop');
});
