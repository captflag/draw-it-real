// Draw it real — draw on the camera picture, the drawing inflates into a 3D toy you can grab, throw and film.
// This file is the interface: fingers, buttons, the shelf, prompts and the frame loop.
//   core.js   pure logic (physics, wheel and edge detection, tilt, toy text) — covered by `npm test`
//   scene.js  the 3D side        media.js  camera, sound, sensors, photo and video
// Test hooks (no phone needed):  ?demo     skips the start screen, runs the self-check, spawns sample toys
//                                ?fakecam  feeds a moving test pattern (with a table edge) in place of a real camera
//                                ?sw       turns on the offline cache on localhost too
import { TAU, clamp, COLOURS, COLOUR_NAMES, LOOK_NAMES, stepPhysics, collide, leaveLedge, trackLedges, findWheels,
  encodeToy, decodeToy, nextPrompt, MAX_STROKES } from './core.js';
import { view, renderer, resize as resizeScene, tickEnv, render, things, addThing, removeThing, pose, thingAt, inflate } from './scene.js';
import { sound, sfx, unlockAudio, startCamera, cameraNeedsRestart, loadHands, handsReady, readHand, tilt, startTilt,
  lookForLedges, takePhoto, canRecord, startRecording, deliver, shareLink, cameraEvents } from './media.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const demo = params.has('demo'), fakecam = params.has('fakecam');
const ink = $('ink'), ctx = ink.getContext('2d');
const store = {                                       // remembered on this device
  unsaved: {},                                        // what the device refused to keep (storage full or blocked): still good for this visit
  get(k) { if (k in this.unsaved) return this.unsaved[k]; try { return localStorage.getItem('draw-it-real.' + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('draw-it-real.' + k, v); delete this.unsaved[k]; } catch { this.unsaved[k] = v; } },
  list(k) { try { const v = JSON.parse(this.get(k)); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; } catch { return []; } },
};

let toastTimer;
function say(text, ms = 3500) {                       // ms = 0 keeps the message up until the next one
  clearTimeout(toastTimer);
  if (text) $('toast').textContent = text;
  $('toast').dataset.staying = text && !ms ? 'yes' : '';   // a message that stays up is a problem the person must see
  $('toast').classList.toggle('show', !!text);
  if (text && ms) toastTimer = setTimeout(() => $('toast').classList.remove('show'), ms);
}

let inkDirty = true;
function resize() {
  resizeScene();
  const dpr = Math.min(devicePixelRatio || 1, 2);
  ink.width = view.W * dpr; ink.height = view.H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  inkDirty = true;
}
addEventListener('resize', resize);
resize();

// ---------- the world the toys live in: screen size, which way is down, real edges to land on ----------
const world = { W: 0, H: 0, gx: 0, gy: 1, ledges: [] };
const sparks = [], flashes = [];                      // birth bursts, and the glow where a toy lands on a real edge
const hooks = {
  thud: sfx.thud,
  bump(speed, a, b) {
    if (speed > 500) sfx.thud(speed);
    if ([a, b].some(t => t.held || t.age - t.thrownAt < 3)) emit({ type: 'bump', speed });   // two toys hopping into each other is not a throw
  },
  ledge(t, L) { flashes.push({ y: L.y, x0: L.x0, x1: L.x1, age: 0 }); sfx.boop(); emit({ type: 'ledge' }); },
};
function burst(x, y, size, c) {
  sparks.push({ x, y, size, c, age: 0, bits: Array.from({ length: 24 }, () => [Math.random() * TAU, 0.5 + Math.random() * 0.5]) });
}
function welcome(t) {                                  // a toy just appeared
  sfx.pop();
  burst(t.x, t.ground - t.h / 2, Math.max(t.w, t.h), t.c);
  refreshButtons();
}

// real edges: looked for a few times a second while the camera runs
let edgesOn = store.get('edges') !== 'off', edgeAge = 0;
function watchEdges(dt) {
  if ((edgeAge += dt) < 0.4) return;
  edgeAge = 0;
  world.ledges = trackLedges(world.ledges, edgesOn && view.live ? lookForLedges() : []);
}

// ---------- fingers: draw on empty space, grab a thing to carry and throw it, tap a thing to make it jump ----------
let strokes = [];                                    // each stroke: an array of [x, y] points with .c = its ink colour
let look = LOOK_NAMES.includes(store.get('look')) ? store.get('look') : 'Plastic';
let colour = COLOURS.includes(store.get('colour')) ? store.get('colour') : 'surprise';   // the ink colour for new strokes
const pen = (points, c) => Object.assign(points, { c });
const fingers = new Map();                           // pointer id -> { s: stroke } or { t: thing, ... }
ink.addEventListener('contextmenu', e => e.preventDefault());   // a right-click menu would swallow the release and leave the pointer "down"
ink.addEventListener('pointerdown', e => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  closePanels();
  try { ink.setPointerCapture(e.pointerId); } catch { /* keeps working without capture */ }
  const x = e.clientX, y = e.clientY, t = thingAt(x, y);
  if (t) {
    if (t.held) return;                              // another finger already has this toy
    leaveLedge(t);
    t.held = true; t.vx = t.vz = 0;
    fingers.set(e.pointerId, { t, dx: t.x - x, dy: t.ground - t.z - y, x0: x, y0: y, x, y, time: e.timeStamp, t0: e.timeStamp, vx: 0, vy: 0, moved: false });
    return;
  }
  const s = pen([[x, y]], colour);
  fingers.set(e.pointerId, { s });
  strokes.push(s);
  say('');
});
ink.addEventListener('pointermove', e => {
  const f = fingers.get(e.pointerId);
  if (!f) return;
  if (f.s) {
    const all = e.getCoalescedEvents?.();            // every sample the screen saw, not just one per frame
    for (const c of all?.length ? all : [e]) {       // points closer than 1.5 px add nothing and would pile up without limit
      const p = f.s[f.s.length - 1];
      if (Math.hypot(c.clientX - p[0], c.clientY - p[1]) >= 1.5) f.s.push([c.clientX, c.clientY]);
    }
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
  t.x = clamp(f.x + f.dx, 0, view.W);
  t.vx = clamp(f.vx, -2600, 2600); t.vz = clamp(-f.vy, -2600, 2600);   // so a carried toy knocks others away, but not into orbit
  if (feet > t.floor) { t.floor = t.ground = Math.min(feet, view.H - 4); t.z = 0; }   // dragged below its floor: the floor comes along
  else t.z = t.floor - feet;
});
for (const type of ['pointerup', 'pointercancel']) ink.addEventListener(type, e => {
  const f = fingers.get(e.pointerId);
  if (!f) return;
  fingers.delete(e.pointerId);
  if (f.s) {
    const i = strokes.indexOf(f.s);                  // may already be gone (undone, cleared, or made into a toy)
    if (i >= 0 && f.s.length < 2) strokes.splice(i, 1);
    refreshButtons();
    return;
  }
  const t = f.t;
  t.held = false;
  if (!f.moved && e.timeStamp - f.t0 < 350) {        // a tap: jump and twirl
    t.vz = t.jump * 1.15; t.vx = 0; t.spinV = 14 * t.dir;
    sfx.boop();
  } else {                                           // a throw
    if (e.timeStamp - f.time > 120) f.vx = f.vy = 0; // finger had stopped before letting go
    t.vx = clamp(f.vx, -2600, 2600);
    t.vz = clamp(-f.vy, -2600, 2600);
    t.spinV += t.vx * 0.006;
    t.thrownAt = t.age;
    if (t.z <= 0) t.vz = Math.max(0, t.vz);
  }
});

function drawInk(cursor, dt) {
  ctx.clearRect(0, 0, view.W, view.H);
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
  for (const f of flashes) {                          // the real edge a toy just landed on lights up for a moment
    f.age += dt;
    ctx.strokeStyle = `rgba(255,255,255,${Math.max(0, 1 - f.age / 0.6)})`;
    ctx.lineWidth = 3; ctx.shadowColor = '#fff'; ctx.shadowBlur = 16;
    ctx.beginPath(); ctx.moveTo(f.x0, f.y); ctx.lineTo(f.x1, f.y); ctx.stroke();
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
  for (const list of [sparks, flashes])
    for (let i = list.length - 1; i >= 0; i--) if (list[i].age >= (list === sparks ? 0.8 : 0.6)) list.splice(i, 1);
  if (cursor) {
    ctx.fillStyle = cursor.pinch ? '#ffd028' : 'rgba(255,255,255,.7)';
    ctx.beginPath(); ctx.arc(cursor.x, cursor.y, 9, 0, TAU); ctx.fill();
  }
}

// ---------- camera ----------
let facing = 'environment', wantCamera = false;
const CAMERA_TROUBLE = {
  NotAllowedError: 'Camera access is blocked. Allow the camera for this site in your browser settings, then reload.',
  NotFoundError: 'No camera found on this device.',
  NotReadableError: 'The camera is busy in another app. Close it there, then reload.',
  Unsupported: 'This browser cannot open the camera. Open this page in Safari or Chrome.',
  Insecure: 'The camera needs an https:// address.',
};
async function openCamera() {
  const result = await startCamera(facing, fakecam);
  // keep trying when the page comes back, unless this camera can never work (refused, missing, unsupported):
  // a camera that was merely busy for a moment must not be given up on
  wantCamera = result.ok || !['NotAllowedError', 'NotFoundError', 'Insecure', 'Unsupported'].includes(result.reason);
  $('flip').hidden = !result.ok || result.cameras < 2;
  $('air').hidden = $('edges').hidden = !result.ok;
  if (!result.ok) setAir(false);
  if (!result.ok) say((CAMERA_TROUBLE[result.reason] || 'Camera problem (' + result.reason + ').') + ' You can still draw.', 0);
  return result.ok;
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (recorder) toggleRecord(); return; }   // nothing is drawn while hidden: finish the video now, not as a frozen minute
  if (wantCamera && cameraNeedsRestart()) openCamera();
});
document.addEventListener('pointerdown', unlockAudio, true);   // phones suspend sound after a call or a lock; any touch anywhere wakes it

// ---------- optional: draw in the air by pinching ----------
let airOn = false, pinching = false, tip = null, airStroke = null;
function endAirStroke() {                              // a pinch too short to draw anything leaves nothing behind
  const i = strokes.indexOf(airStroke);
  if (i >= 0 && airStroke.length < 2) { strokes.splice(i, 1); refreshButtons(); }
  airStroke = null;
}
function setAir(on) {
  airOn = on; $('air').setAttribute('aria-pressed', on);
  if (!on) { endAirStroke(); pinching = false; tip = null; }   // or the next pinch would join up with this one
}
async function toggleAir() {
  setAir(!airOn);
  if (!airOn) return say('');
  if (handsReady()) return say('Pinch thumb and finger in front of the camera to draw.');
  say('Loading hand tracking…', 0);
  try { await loadHands(); if (airOn) say('Pinch thumb and finger in front of the camera to draw.'); }
  catch { setAir(false); say('Hand tracking could not load. Check the connection and try again.'); }
}
function trackHand() {
  if (!airOn || !handsReady()) return null;
  let hand;
  try { hand = readHand(); }
  catch { setAir(false); say('Hand tracking stopped. Tap the hand button to try again.'); return null; }
  if (!hand) { endAirStroke(); pinching = false; tip = null; return null; }
  const was = pinching;
  pinching = hand.gap < (pinching ? 0.45 : 0.3);      // two thresholds stop flicker
  tip = tip ? [tip[0] * 0.5 + hand.tip[0] * 0.5, tip[1] * 0.5 + hand.tip[1] * 0.5] : hand.tip;  // smooth jitter
  if (pinching) {                                     // the stroke may have been made into a toy, undone or cleared mid-pinch: start a new one
    if (!was || !strokes.includes(airStroke)) strokes.push(airStroke = pen([], colour));
    const p = airStroke[airStroke.length - 1];
    if (!p || Math.hypot(tip[0] - p[0], tip[1] - p[1]) >= 1.5) airStroke.push(tip);
    refreshButtons();
  } else if (was) endAirStroke();
  return { x: tip[0], y: tip[1], pinch: pinching };
}

// ---------- making, undoing, clearing ----------
let busy = false, taughtGrab = false, wipes = 0;
function refreshButtons() {
  const drawn = strokes.some(s => s.length > 1);
  $('make').disabled = busy || !drawn;
  $('undo').disabled = !strokes.length && !things.length;
  $('clear').disabled = $('undo').disabled && !busy;   // while a toy is building, Clear cancels it
}
async function make() {
  if (busy || !strokes.some(s => s.length > 1)) return;
  busy = true;
  const drawn = strokes;
  const mine = drawn.map(s => pen(s.slice(), s.c));    // a copy: a finger still drawing must not change the toy after the fact
  strokes = []; inkDirty = true;
  refreshButtons();
  const wipesBefore = wipes;
  const t = await addThing(mine, look);
  busy = false;
  if (wipes !== wipesBefore) { if (t) removeThing(t); return refreshButtons(); }   // cleared while it was building: stay cleared
  if (!t) { strokes = drawn.concat(strokes); inkDirty = true; say('Draw something a bit bigger.'); return refreshButtons(); }   // the strokes themselves, not the copies
  welcome(t);
  keep(t);
  if (!taughtGrab) { taughtGrab = true; say(t.vehicle ? 'It drives. Grab it, throw it, or tap it.' : 'Grab it, throw it, or tap it.', 5000); }
  emit({ type: 'made', wheels: t.wheels.length / 2, colours: t.colours, look: t.lookName, count: things.length });
}
function undo() {                                      // last stroke first; with no strokes left, the newest thing
  if (strokes.pop()) inkDirty = true;
  else if (things.length) removeThing(things[things.length - 1]);
  refreshButtons();
}
function clearAll() {
  wipes++;
  strokes = []; inkDirty = true;
  [...things].forEach(removeThing);
  refreshButtons();
}
$('make').onclick = make;
$('undo').onclick = undo;
$('clear').onclick = clearAll;
$('air').onclick = toggleAir;
$('flip').onclick = () => { facing = facing === 'environment' ? 'user' : 'environment'; openCamera(); };

sound.on = store.get('sound') !== 'off';
function showSound() {
  $('sound').setAttribute('aria-label', sound.on ? 'Sound on' : 'Sound off');
  $('sound').title = sound.on ? 'Sound on' : 'Sound off';
  $('waves').setAttribute('d', sound.on ? 'M15.5 9.2a4 4 0 0 1 0 5.6M18.2 6.5a8 8 0 0 1 0 11' : 'M16 9.5l5 5M21 9.5l-5 5');
}
$('sound').onclick = () => { sound.on = !sound.on; store.set('sound', sound.on ? 'on' : 'off'); showSound(); if (sound.on) { unlockAudio(); sfx.boop(); } };
showSound();

function showEdges() {
  $('edges').setAttribute('aria-pressed', edgesOn);
  $('edges').title = edgesOn ? 'Toys land on real edges: on' : 'Toys land on real edges: off';
  $('edges').setAttribute('aria-label', $('edges').title);
}
$('edges').onclick = () => {
  edgesOn = !edgesOn; store.set('edges', edgesOn ? 'on' : 'off'); showEdges(); edgeAge = 1;
  say(edgesOn ? 'Toys can land on real edges, like a table or a shelf.' : 'Toys ignore real edges.');
};
showEdges();

// ---------- panels above the bottom bar: ink and look, and the shelf ----------
function closePanels() {
  $('tray').hidden = $('shelf').hidden = true;
  $('style').setAttribute('aria-expanded', 'false'); $('shelfBtn').setAttribute('aria-expanded', 'false');
}
function togglePanel(panel, button) {
  const open = $(panel).hidden;
  closePanels();
  $(panel).hidden = !open;
  $(button).setAttribute('aria-expanded', open);
  return open;
}
const SURPRISE = 'conic-gradient(#ff4d3d, #ffc928, #23c58a, #2aa8ff, #8b5cf6, #ff5fa8, #ff4d3d)';
function showStyle() {
  $('style').style.setProperty('--swatch', colour === 'surprise' ? SURPRISE : colour);
  for (const b of $('looks').children) b.setAttribute('aria-pressed', b.textContent === look);
  for (const b of $('colours').children) b.setAttribute('aria-pressed', b.dataset.c === colour);
}
for (const name of LOOK_NAMES) {
  const b = document.createElement('button');
  b.className = 'chip'; b.textContent = name;
  b.onclick = () => { look = name; store.set('look', name); showStyle(); };
  $('looks').append(b);
}
for (const c of ['surprise', ...COLOURS]) {
  const b = document.createElement('button');
  b.className = 'dot'; b.dataset.c = c;
  b.style.setProperty('--c', c === 'surprise' ? SURPRISE : c);
  b.setAttribute('aria-label', c === 'surprise' ? 'Surprise me' : COLOUR_NAMES[COLOURS.indexOf(c)]);
  b.title = b.getAttribute('aria-label');
  b.onclick = () => { colour = c; store.set('colour', c); showStyle(); };
  $('colours').append(b);
}
$('style').onclick = () => togglePanel('tray', 'style');
showStyle();

// ---------- the shelf: every toy you make is kept on this device, as a short piece of text ----------
const SHELF_SIZE = 24;
let shelf = store.list('shelf').filter(decodeToy), chosen = null;
const readShelf = () => store.list('shelf').filter(decodeToy);
function keep(t) {
  if (t.strokes.length > MAX_STROKES) say('This toy has more strokes than can be saved. The shelf keeps the first ' + MAX_STROKES + '.', 6000);
  const text = encodeToy({ look: t.lookName, strokes: t.strokes });
  shelf = [text, ...readShelf().filter(s => s !== text)].slice(0, SHELF_SIZE);   // read again: another tab may have added toys
  store.set('shelf', JSON.stringify(shelf));
}
function thumbnail(toy) {
  const c = document.createElement('canvas'), size = 60, pad = 8;
  c.width = c.height = size * 2;                       // drawn at double size for sharp screens
  const g = c.getContext('2d'), k = (size - pad * 2) / Math.max(toy.w, toy.h);
  g.setTransform(2 * k, 0, 0, 2 * k, 2 * (size - toy.w * k) / 2, 2 * (size - toy.h * k) / 2);
  g.lineWidth = 3 / k; g.lineJoin = g.lineCap = 'round';
  for (const s of toy.strokes) {
    g.beginPath();
    s.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]));
    g.strokeStyle = s.c;
    if (Math.hypot(s[0][0] - s[s.length - 1][0], s[0][1] - s[s.length - 1][1]) < 0.25 * Math.max(toy.w, toy.h)) { g.closePath(); g.fillStyle = s.c + '66'; g.fill(); }
    g.stroke();
  }
  return c;
}
function showShelf() {
  shelf = readShelf();
  $('shelfList').replaceChildren(...shelf.map((text, i) => {
    const b = document.createElement('button');
    b.className = 'toycard'; b.append(thumbnail(decodeToy(text)));
    b.setAttribute('aria-label', 'Saved toy ' + (i + 1)); b.setAttribute('aria-pressed', text === chosen);
    b.onclick = () => { chosen = text === chosen ? null : text; showShelf(); };
    return b;
  }));
  if (!shelf.includes(chosen)) chosen = null;
  $('shelfEmpty').hidden = shelf.length > 0;
  $('shelfActions').hidden = !chosen;
}
/** Put a saved or shared toy on screen, centred, shrunk if it was drawn on a bigger screen. */
async function bringOut(text, yCentre = view.H * 0.42) {
  const toy = decodeToy(text);
  if (!toy) return null;
  const k = Math.min(1, view.W * 0.7 / toy.w, view.H * 0.4 / toy.h);
  const x0 = view.W / 2 - toy.w * k / 2 + (Math.random() - 0.5) * view.W * 0.2, y0 = yCentre - toy.h * k / 2;
  const wipesBefore = wipes;
  const t = await addThing(toy.strokes.map(s => pen(s.map(p => [x0 + p[0] * k, y0 + p[1] * k]), s.c)), toy.look);
  if (t && wipes !== wipesBefore) { removeThing(t); return null; }   // cleared while it was building: stay cleared
  return t;
}
$('shelfBtn').onclick = () => { if (togglePanel('shelf', 'shelfBtn')) showShelf(); };
$('bring').onclick = async () => {
  const text = chosen;
  if (!text) return;
  closePanels();
  const t = await bringOut(text);
  if (t) welcome(t);
};
$('share').onclick = async () => {
  if (!chosen) return;
  const result = await shareLink(location.origin + location.pathname + '#toy=' + chosen);
  if (result === 'copied') say('Link copied. Anyone who opens it gets this toy.');
  else if (result === 'failed') say('The link could not be shared.');
};
$('forget').onclick = () => {
  if (!chosen) return;
  shelf = readShelf().filter(s => s !== chosen); chosen = null;
  store.set('shelf', JSON.stringify(shelf));
  showShelf();
};

// ---------- small things to try ----------
let promptsOn = store.get('prompts') !== 'off', finished = store.list('finished'), prompt = null;
const skipped = [];
function showPrompt() {
  const can = { tilt: tilt.seen, ledges: view.live && edgesOn };
  prompt = promptsOn && started ? nextPrompt([...finished, ...skipped], can) : null;
  if (!prompt && skipped.length && promptsOn && started) { skipped.length = 0; prompt = nextPrompt(finished, can); }   // been through them all: start over
  $('prompt').hidden = !prompt;
  if (prompt) $('promptText').textContent = 'Try this: ' + prompt.text.charAt(0).toLowerCase() + prompt.text.slice(1);
}
/** Something happened in the app. If it finishes the current prompt, celebrate and offer the next one. */
function emit(event) {
  if (!prompt || !prompt.done(event)) return;
  finished.push(prompt.id);
  store.set('finished', JSON.stringify(finished));
  sfx.win();
  burst(view.W / 2, 90, 160, '#ffd028');
  say('Done: ' + prompt.text.charAt(0).toLowerCase() + prompt.text.slice(1) + '.', 3000);
  prompt = null;
  $('prompt').hidden = true;
  setTimeout(showPrompt, 3200);
}
$('promptText').onclick = () => { if (prompt) skipped.push(prompt.id); showPrompt(); };
$('promptOff').onclick = () => { promptsOn = false; store.set('prompts', 'off'); showPrompt(); };

addEventListener('keydown', e => {
  if ($('start').hidden === false || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;   // Ctrl+R must still reload, a held key must not repeat
  const run = { ' ': make, c: clearAll, z: undo, r: toggleRecord, p: photo }[e.key];
  if (run) { e.preventDefault(); run(); }              // preventDefault: Space must not also press the focused button
});

// ---------- photo and video ----------
const MAX_SECONDS = 60;
let recorder = null, clip = null, stopping = false;
$('rec').hidden = !canRecord;
function photo() {
  if (clip) return;
  closePanels();
  const file = takePhoto(ink);
  sfx.snap();
  $('flash').classList.remove('go'); void $('flash').offsetWidth; $('flash').classList.add('go');
  deliver(file).then(result => { if (result !== 'ok' && result !== 'cancel') say('The photo could not be saved (' + result + ').'); });
}
async function toggleRecord() {
  if (!canRecord || clip || stopping) return;        // stopping: a second tap while the video is being finished must not start another
  if (!recorder) {
    closePanels();
    try { recorder = startRecording(ink); }
    catch { return say('This browser could not start recording.'); }
    $('rec').setAttribute('aria-pressed', 'true'); $('rec').setAttribute('aria-label', 'Stop recording');
    $('rectime').textContent = '0:00'; $('rectime').hidden = false;
    return;
  }
  const finishing = recorder;
  recorder = null; stopping = true;
  clip = await finishing.stop();
  stopping = false;
  $('rec').setAttribute('aria-pressed', 'false'); $('rec').setAttribute('aria-label', 'Record video');
  $('rectime').hidden = true;
  $('clipinfo').textContent = 'Video ready, ' + (clip.size / 1e6).toFixed(1) + ' MB';
  $('bottom').hidden = true; $('clipbar').hidden = false;
}
function closeClip() { clip = null; $('clipbar').hidden = true; $('bottom').hidden = false; }
$('photo').onclick = photo;
$('rec').onclick = toggleRecord;
$('discard').onclick = closeClip;
$('save').onclick = async () => {
  const result = await deliver(clip);
  if (result === 'ok') { closeClip(); say('Saved.'); }
  else if (result !== 'cancel') say('The video could not be saved (' + result + '). Try again.', 0);   // backed out: keep the video to try again
};

// ---------- main loop ----------
let last = performance.now(), hadCursor = false, slow = 0, slid = 0;
renderer.setAnimationLoop(now => {
  try {
    const raw = (now - last) / 1000, dt = Math.min(raw, 0.05);
    last = now;
    if (raw < 0.25) {                                    // struggling phone: trade sharpness for smoothness
      slow = raw > 0.045 ? slow + raw : Math.max(0, slow - raw * 2);
      if (slow > 2.5 && view.quality > 1) { view.quality = Math.max(1, view.quality - 0.5); slow = 0; resize(); }
    }
    world.W = view.W; world.H = view.H; world.gx = tilt.gx; world.gy = tilt.gy;
    watchEdges(dt);
    const cursor = trackHand();
    for (const t of things) stepPhysics(t, dt, world, hooks);
    collide(things, hooks);
    for (const t of things) pose(t);
    if (Math.abs(world.gx) > 0.25 && things.some(t => Math.abs(t.slide) > 60)) { if ((slid += dt) > 0.6) emit({ type: 'slide' }); } else slid = 0;
    tickEnv(dt);
    if (inkDirty || cursor || hadCursor || sparks.length || flashes.length) { drawInk(cursor, dt); inkDirty = false; }
    hadCursor = !!cursor;
    render();
    if (recorder) {                                      // right after rendering, while the 3D picture is still readable
      recorder.frame();
      const s = recorder.seconds();
      $('rectime').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
      if (s >= MAX_SECONDS) toggleRecord();
    }
  } catch (err) {                                      // the 3D library stops calling us after an uncaught error: one bad frame must not freeze the app
    console.error(err);
  }
});

// ---------- start screen ----------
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
let started = false;
const gift = location.hash.startsWith('#toy=') && decodeToy(location.hash.slice(5)) ? location.hash.slice(5) : null;   // a toy someone sent
/** The live toys behind the title (or the toy you were sent), and the ?demo scene. They leave when the app starts. */
function sampleToys(yCentre) {
  const u = Math.min(view.W / 5.5, view.H / 7, 130);
  const showOnly = t => { if (t && started && !demo) removeThing(t); refreshButtons(); };
  if (gift && !demo) return bringOut(gift, yCentre).then(showOnly);
  const recipe = [
    [[star(view.W * 0.5, yCentre, u, '#ffc928')], 'Plastic'],
    [[heart(view.W * 0.2, yCentre - u * 0.4, u * 0.8, '#ff5fa8')], 'Metal'],
    [car(view.W * 0.78, yCentre + u * 0.2, u * 0.95, '#ff4d3d'), 'Plastic'],
  ];
  if (demo) recipe.push([face(view.W * 0.35, yCentre + u * 2, u * 0.8), 'Plastic']);
  for (const [s, lookName] of recipe) addThing(s, lookName).then(showOnly);
}
function begin() {
  started = true;
  unlockAudio();
  startTilt();                                         // iPhones ask the person; must be asked from this tap
  [...things].forEach(removeThing);
  $('start').hidden = true; $('top').hidden = false; $('bottom').hidden = false;
  $('air').hidden = $('edges').hidden = $('flip').hidden = true;   // shown once a camera is running
  refreshButtons();
  setTimeout(showPrompt, 9000);
  if (gift) {
    history.replaceState(null, '', location.pathname + location.search);   // a reload should not bring it out twice
    bringOut(gift).then(t => {
      if (!t) return;
      welcome(t); keep(t);
      if (!$('toast').dataset.staying) say('Here is the toy you were sent. Grab it, throw it, or tap it.', 6000);   // never over a camera problem
    });
  }
}
$('go').onclick = async () => {
  begin();
  if (await openCamera() && !gift) say('Draw a shape with your finger.', 6000);
};
$('nocam').onclick = () => { begin(); if (!gift) say('Draw a shape with your finger.', 6000); };

addEventListener('hashchange', () => { if (location.hash.startsWith('#toy=')) location.reload(); });   // a second toy link opened in this tab
let lastRescue = 0;
cameraEvents.lost = () => {                            // the system took the camera away while we were showing it: try once to get it back
  if (document.hidden || performance.now() - lastRescue < 10000) return;
  lastRescue = performance.now();
  openCamera();
};

if ('serviceWorker' in navigator && (location.protocol === 'https:' || params.has('sw'))) navigator.serviceWorker.register('sw.js').catch(() => {});

if (demo) {
  begin();
  if (fakecam) openCamera();
  window.app = { things, world, tilt, view, addThing, bringOut, emit, findWheels, encodeToy, decodeToy, shapes: { ring, star, heart, car, face, pen },
    get strokes() { return strokes; }, get shelf() { return shelf; }, get prompt() { return prompt?.id; }, get recTracks() { return recorder?.tracks; } };
  // self-check, on the real mesh builder: a drawn circle must come out as a sphere, and a toy must survive being saved as text
  const t0 = performance.now();
  const ball = await inflate([Object.assign(ring(300, 300, 100), { col: '#ffffff' })]);
  const ms = Math.round(performance.now() - t0);
  ball.geo.computeBoundingBox();
  const b = ball.geo.boundingBox, depth = b.max.z, width = (b.max.x - b.min.x) / 2;
  const saved = decodeToy(encodeToy({ look: 'Metal', strokes: car(400, 300, 150, '#ff4d3d').map(s => Object.assign(s, { col: s.c })) }));
  const checks = {
    sphere: Math.abs(depth - 100) < 12 && Math.abs(width - 100) < 12 && Math.abs(b.min.z + depth) < 2 && Math.abs(b.min.y) < 1,
    carHasTwoWheels: findWheels(car(400, 300, 150, '#ff4d3d'))?.length === 2,
    savedCarStillHasWheels: saved?.look === 'Metal' && findWheels(saved.strokes)?.length === 2,
  };
  const ok = Object.values(checks).every(Boolean);
  console.log(ok ? 'demo ok' : 'DEMO FAILED', JSON.stringify(checks), 'build ms', ms, 'vertices', ball.geo.attributes.position.count);
  document.title = ok ? 'demo ok' : 'DEMO FAILED';
  sampleToys(view.H * 0.36);
} else {
  sampleToys(view.H * 0.27);
  $('go').textContent = gift ? 'Start camera and play' : 'Start camera';
  $('go').disabled = false;
  $('nocam').hidden = false;
}
