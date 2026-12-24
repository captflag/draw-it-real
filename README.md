# Draw it real

Draw on your camera with a finger. Your drawing puffs up into a 3D toy you can grab, throw and film.

**Open it:** https://captflag.github.io/draw-it-real/ (Safari on iPhone, Chrome on Android or a computer).

## What you can do

- **Draw** on the camera picture. A closed outline becomes a solid shape, an open line becomes a tube, and several strokes make one toy.
- **Use several ink colours** in one drawing. Details drawn on top of a shape (eyes, stripes, windows) are painted onto the toy.
- **Draw wheels.** Two or more circles side by side along the bottom of a drawing become spinning wheels, and the toy drives instead of hopping.
- **Make it real** inflates the drawing into a 3D object that reflects your actual room.
- **Grab** a toy to carry it, **throw** it, or **tap** it to make it jump and twirl. Toys bump into each other.
- **Tilt the phone** and the toys slide downhill.
- **Real edges.** Toys can land on long horizontal edges the camera sees, such as a table or a shelf, and follow them when the phone moves a little. The button with a ball on a line turns this off.
- **The shelf** keeps every toy you make on this device. Bring one back out, delete it, or **share a link** that gives someone else the same toy.
- **Looks:** plastic, clay, metal, glass or jelly.
- **Photo and video.** Record up to 60 seconds, with the toy sounds, and save or share. The buttons are not in the picture. Mute the sound button to record a silent video.
- **Things to try** are suggested at the top. Tap one to see a different one, or the cross to stop them.
- **Draw in the air** (hand button): pinch thumb and finger in front of the camera. This part needs a connection the first time.
- **Works offline** after the first visit, and can be added to the home screen.

The camera picture stays on your device. Nothing is uploaded. A shared link carries the drawing itself inside the link; nothing is stored on a server.

## How it is built

There is no build step. The page loads four plain JavaScript modules:

| File | What it holds |
| --- | --- |
| `core.js` | Pure logic: physics, bumping, wheel detection, edge detection, tilt maths, toys as text, prompts. No page, camera or 3D library. |
| `scene.js` | The 3D side: lighting from the room, turning strokes into meshes, posing toys. |
| `media.js` | Camera, sound, hand tracking, tilt sensor, edge sampling, photo and video. |
| `app.js` | The interface: fingers, buttons, the shelf, prompts and the frame loop. |

`index.html` is the page and its styling, and `sw.js` keeps a copy for offline use.

How a drawing becomes a toy:

1. The strokes are painted onto a 96×96 grid.
2. A Poisson solve inside that silhouette gives the thickness at every point, so a drawn circle becomes a true sphere.
3. Marching cubes turns that into a closed mesh, which is welded and Taubin-smoothed. The work is done in short slices so the camera picture never freezes.
4. With several ink colours, the drawing itself is projected onto the mesh as its colour map.
5. three.js renders it with physically based materials. The camera picture is wrapped around the toys as their
   environment, which is why metal and glass show your room.

## Tests

    npm test

runs the unit tests for `core.js` with Node's built-in test runner (Node 20 or newer, nothing to install). They also run on every push.

The parts that need a browser are checked by opening the page with test hooks:

- `http://localhost:8765/?demo` skips the start screen, runs a self-check on the real mesh builder (the tab title reads "demo ok") and spawns sample toys.
- `http://localhost:8765/?demo&fakecam` also feeds a moving test pattern with a table edge in place of a camera.

## Run it locally

Any static file server works. The camera needs `https://` or `localhost`.

    python -m http.server 8765

## Credits

- [three.js](https://threejs.org), MIT licence, bundled in `vendor/` (`vendor/three-LICENSE`).
- Bagel Fat One typeface, SIL Open Font Licence, bundled in `vendor/` (`vendor/BagelFatOne-OFL.txt`).
- Hand tracking for drawing in the air uses MediaPipe, loaded on demand.
