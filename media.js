// The device side: sound, camera, hand tracking, the phone's tilt, real edges in the picture, photo and video.
// Nothing here touches buttons or messages; app.js decides what to tell the person.
import { clamp, tiltToGravity, findLedges } from './core.js';
import { view, video, renderer, render, showCamera } from './scene.js';

// ---------- sound: tiny synthesised blips, no audio files ----------
let audio = null, master = null;
export const sound = { on: true };
export function unlockAudio() {                        // browsers only allow sound after a tap
  try {
    if (!audio) {
      audio = new (window.AudioContext || window.webkitAudioContext)();
      master = audio.createGain();
      master.connect(audio.destination);
    }
    audio.resume();
  } catch { /* silent is fine */ }
}
function blip(from, to, seconds, volume, delay = 0) {
  if (!sound.on || !audio || audio.state !== 'running') return;
  const osc = audio.createOscillator(), gain = audio.createGain(), t = audio.currentTime + delay;
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + seconds);
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + seconds);
  osc.connect(gain).connect(master);
  osc.start(t); osc.stop(t + seconds);
}
export const sfx = {
  pop: () => blip(240, 900, 0.17, 0.22),               // a drawing comes to life
  boop: () => blip(520, 780, 0.09, 0.14),              // tapped
  snap: () => blip(1800, 900, 0.05, 0.12),             // photo taken
  thud: hit => blip(140, 60, 0.13, clamp(hit / 5000, 0.04, 0.3)),   // landed or bumped hard
  win: () => { blip(660, 660, 0.1, 0.16); blip(880, 880, 0.1, 0.16, 0.1); blip(1320, 1320, 0.22, 0.16, 0.2); },   // a prompt finished
};

// ---------- camera ----------
let stream = null;
function testPattern() {                               // ?fakecam: a moving picture with a "table" in it, standing in for a camera
  const c = document.createElement('canvas');
  c.width = 640; c.height = 480;
  const g = c.getContext('2d');
  setInterval(() => {
    const t = performance.now() / 1000;
    for (let i = 0; i < 8; i++) { g.fillStyle = `hsl(${i * 45 + t * 40}, 60%, ${30 + 8 * Math.sin(t + i)}%)`; g.fillRect(i * 80, 0, 80, 480); }
    g.fillStyle = '#e8e2d4'; g.fillRect(60, 300, 520, 180);            // the table: its top edge is a real edge to land on
    g.fillStyle = '#fff'; g.fillRect(320 + 250 * Math.sin(t), 120, 60, 60);
    g.fillStyle = '#000'; g.font = '40px sans-serif'; g.fillText('TEST CAMERA', 20, 60);
  }, 33);
  return c.captureStream(30);
}
let starting = Promise.resolve();
/** Called when the camera stops by itself while the page is showing (the system took it away). */
export const cameraEvents = { lost: null };
/**
 * Start (or switch) the camera. Resolves to { ok, cameras } or { ok: false, reason } with a reason app.js can explain.
 * Starts are queued: two at once (a double tap on Flip) would otherwise leave both cameras running.
 */
export function startCamera(facing, fake) {
  return starting = starting.then(() => openCamera(facing, fake));
}
async function openCamera(facing, fake) {
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
  let fresh = null;
  try {
    if (!fake && !navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: isSecureContext ? 'Unsupported' : 'Insecure' });
    fresh = fake ? testPattern() : await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    video.srcObject = fresh;
    await video.play();
    const track = fresh.getVideoTracks()[0];
    view.mirrored = !fake && track.getSettings().facingMode !== 'environment';  // selfie cams and laptop webcams act like a mirror
    track.addEventListener('ended', () => { if (stream === fresh) { stream = null; showCamera(false); cameraEvents.lost?.(); } });
    stream = fresh;
    showCamera(true);
    const cameras = fake ? 1 : (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput').length;
    return { ok: true, cameras };
  } catch (err) {
    fresh?.getTracks().forEach(t => t.stop());           // never leave a camera running that nothing shows
    stream = null;
    showCamera(false);
    return { ok: false, reason: err.name };
  }
}
/** Phones pause the camera when you leave the page. True if it had to be restarted from scratch. */
export function cameraNeedsRestart() {
  if (stream?.getVideoTracks()[0]?.readyState === 'live') { video.play().catch(() => {}); return false; }
  return true;
}
/** Camera pixel (0..1 of the video frame) -> screen pixel, using the same crop and mirror as the background. */
function toScreen(u, v) {
  const k = Math.max(view.W / video.videoWidth, view.H / video.videoHeight);
  const x = u * video.videoWidth * k + (view.W - video.videoWidth * k) / 2;
  return [view.mirrored ? view.W - x : x, v * video.videoHeight * k + (view.H - video.videoHeight * k) / 2];
}

// ---------- hand tracking, for drawing in the air (needs to be online the first time) ----------
let hands = null, loadingHands = null;
export const handsReady = () => !!hands;
/** Loads once, however many times it is asked for. */
export function loadHands() {
  return loadingHands ??= (async () => {
    const mp = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
    const files = await mp.FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm');
    const open = delegate => mp.HandLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task', delegate },
      runningMode: 'VIDEO', numHands: 1,
    });
    hands = await open('GPU').catch(() => open('CPU'));   // some phones cannot run it on the graphics chip
  })().catch(err => { loadingHands = null; throw err; }); // a failed load can be tried again
}
/** Where the index fingertip is on screen and how pinched the hand is (thumb-to-index gap relative to hand size). Null if no hand. Throws if tracking breaks. */
export function readHand() {
  if (!hands || video.readyState < 2) return null;
  const lm = hands.detectForVideo(video, performance.now()).landmarks[0];
  if (!lm) return null;
  const at = i => toScreen(lm[i].x, lm[i].y);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  return { tip: at(8), gap: dist(at(4), at(8)) / (dist(at(0), at(9)) + 1e-6) };
}

// ---------- the phone's tilt ----------
/** Which way is down, kept up to date once startTilt() has been allowed. `seen` turns true when the sensor reports. */
export const tilt = { gx: 0, gy: 1, seen: false };
/** Must be called from a tap: iPhones ask the person before sharing motion data. */
export function startTilt() {
  const Sensor = window.DeviceOrientationEvent;
  if (!Sensor) return;
  const listen = () => addEventListener('deviceorientation', e => {
    if (e.beta == null || e.gamma == null) return;
    const g = tiltToGravity(e.beta, e.gamma, screen.orientation?.angle ?? window.orientation ?? 0);
    tilt.gx += (g.gx - tilt.gx) * 0.2; tilt.gy += (g.gy - tilt.gy) * 0.2;   // smooth out a shaky hand
    tilt.seen = true;
  });
  if (typeof Sensor.requestPermission === 'function') Sensor.requestPermission().then(answer => { if (answer === 'granted') listen(); }).catch(() => {});
  else listen();
}

// ---------- real edges in the camera picture ----------
const eye = document.createElement('canvas'), eyeCtx = eye.getContext('2d', { willReadFrequently: true });
/** Long horizontal edges in the current camera picture, in screen pixels: [{ y, x0, x1 }]. */
export function lookForLedges() {
  if (!view.live || video.readyState < 2 || !video.videoWidth) return [];
  const w = 80, h = Math.max(20, Math.round(w * view.H / view.W)), s = w / view.W;
  eye.width = w; eye.height = h;
  const k = Math.max(w / video.videoWidth, h / video.videoHeight), vw = video.videoWidth * k, vh = video.videoHeight * k;
  eyeCtx.save();
  if (view.mirrored) { eyeCtx.translate(w, 0); eyeCtx.scale(-1, 1); }
  eyeCtx.drawImage(video, (w - vw) / 2, (h - vh) / 2, vw, vh);
  eyeCtx.restore();
  const rgba = eyeCtx.getImageData(0, 0, w, h).data, gray = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = (rgba[i * 4] * 3 + rgba[i * 4 + 1] * 6 + rgba[i * 4 + 2]) / 10;
  return findLedges(gray, w, h).map(L => ({ y: L.y / s, x0: L.x0 / s, x1: L.x1 / s }));
}

// ---------- photo and video of the picture: camera + toys + drawing, without the buttons ----------
function snapshot(canvas, ink) {                        // the 3D picture is only readable right after it is drawn
  const g = canvas.getContext('2d'), src = renderer.domElement;
  // fit, never stretch: a video keeps the shape it started with, so after the phone is rotated the picture gets bars
  const k = Math.min(canvas.width / src.width, canvas.height / src.height), w = src.width * k, h = src.height * k;
  const x = (canvas.width - w) / 2, y = (canvas.height - h) / 2;
  if (x < 2 && y < 2) {                               // same shape, give or take rounding: fill the frame, no hairline bars
    g.drawImage(src, 0, 0, canvas.width, canvas.height);
    g.drawImage(ink, 0, 0, canvas.width, canvas.height);
    return;
  }
  g.fillStyle = '#000'; g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(src, x, y, w, h);
  g.drawImage(ink, x, y, w, h);
}
/** A JPEG of the picture, made without waiting, so a share sheet still counts as opened by the tap. */
export function takePhoto(ink) {
  const c = document.createElement('canvas'), k = renderer.getPixelRatio();
  c.width = view.W * k; c.height = view.H * k;
  render();
  snapshot(c, ink);
  const bytes = Uint8Array.from(atob(c.toDataURL('image/jpeg', 0.92).split(',')[1]), ch => ch.charCodeAt(0));
  return new File([bytes], 'draw-it-real.jpg', { type: 'image/jpeg' });
}

const recType = window.MediaRecorder && ['video/mp4', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t));
export const canRecord = !!recType;
/**
 * Start filming. Returns { frame(), seconds(), stop(), tracks }: call frame() right after every render;
 * stop() resolves to the video File. The toy sounds are recorded too, unless sound is off.
 */
export function startRecording(ink) {
  const film = document.createElement('canvas');        // kept in the page (1px, see CSS): some browsers only film attached canvases
  film.id = 'film';
  const k = Math.min(renderer.getPixelRatio(), 1280 / Math.max(view.W, view.H));
  film.width = Math.round(view.W * k / 2) * 2; film.height = Math.round(view.H * k / 2) * 2;   // video encoders want even sizes
  document.body.append(film);
  render();                                             // the 3D picture is only readable right after a render: without this the video opens on a black frame
  snapshot(film, ink);
  const options = { mimeType: recType, videoBitsPerSecond: 8e6 }, picture = film.captureStream(30), began = performance.now();
  let rec = null, tap = null;
  try {
    if (sound.on && master && audio.state === 'running') {
      tap = audio.createMediaStreamDestination();
      master.connect(tap);
      rec = new MediaRecorder(new MediaStream([...picture.getVideoTracks(), ...tap.stream.getAudioTracks()]), options);
    }
  } catch { rec = null; }
  try {
    if (!rec) { if (tap) { master.disconnect(tap); tap = null; } rec = new MediaRecorder(picture, options); }   // picture only
    rec.start(1000);
  } catch (err) {                                       // this browser cannot record after all: leave nothing behind
    if (tap) master.disconnect(tap);
    film.remove();
    throw err;
  }
  const chunks = [];
  rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  const done = new Promise(resolve => {
    rec.onstop = () => {
      if (tap) master.disconnect(tap);
      film.remove();
      resolve(new File(chunks, 'draw-it-real.' + (recType.includes('mp4') ? 'mp4' : 'webm'), { type: recType }));
    };
  });
  return {
    tracks: rec.stream.getTracks().map(t => t.kind).join('+'),
    frame: () => snapshot(film, ink),
    seconds: () => Math.floor((performance.now() - began) / 1000),
    stop: () => { if (rec.state !== 'inactive') rec.stop(); return done; },
  };
}

const onPhone = () => matchMedia('(pointer: coarse)').matches;
/** Phone: the share sheet (Save, Instagram, …). Computer: a plain download. Resolves to 'ok', 'cancel' or an error name. */
export async function deliver(file) {
  try {
    if (onPhone() && navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
    else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file); a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
    return 'ok';
  } catch (err) { return err.name === 'AbortError' ? 'cancel' : err.name; }
}
/** Phone: share sheet. Computer: copy to the clipboard. Resolves to 'shared', 'copied', 'cancel' or 'failed'. */
export async function shareLink(url) {
  try {
    if (onPhone() && navigator.share) { await navigator.share({ title: 'Draw it real', text: 'I made this toy. Grab it and throw it.', url }); return 'shared'; }
    await navigator.clipboard.writeText(url);
    return 'copied';
  } catch (err) { return err.name === 'AbortError' ? 'cancel' : 'failed'; }
}
