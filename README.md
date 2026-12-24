# Draw it real

Draw on your camera with a finger. Your drawing puffs up into a 3D toy you can grab, throw and film.

**Open it:** https://captflag.github.io/draw-it-real/ (Safari on iPhone, Chrome on Android or a computer).

## What you can do

- **Draw** on the camera picture. A closed outline becomes a solid shape, an open line becomes a tube, and several strokes make one toy.
- **Use several ink colours** in one drawing. Details drawn on top of a shape (eyes, stripes, windows) are painted onto the toy.
- **Draw wheels.** Two or more circles side by side along the bottom of a drawing become spinning wheels, and the toy drives instead of hopping.
- **Make it real** inflates the drawing into a 3D object that reflects your actual room.
- **Grab** a toy to carry it, **throw** it, or **tap** it to make it jump and twirl. Toys bump into each other.
- **Looks:** plastic, clay, metal, glass or jelly.
- **Photo and video.** Record up to 60 seconds, with the toy sounds, and save or share. The buttons are not in the picture. Mute the sound button to record a silent video.
- **Draw in the air** (hand button): pinch thumb and finger in front of the camera. This part needs a connection the first time.
- **Works offline** after the first visit, and can be added to the home screen.

The camera picture stays on your device. Nothing is uploaded.

## How it works

`index.html` is the page and its styling, `app.js` is everything else, and `sw.js` keeps a copy for offline use. There is no build step.

1. The strokes are painted onto a 96×96 grid.
2. A Poisson solve inside that silhouette gives the thickness at every point, so a drawn circle becomes a true sphere.
3. Marching cubes turns that into a closed mesh, which is welded and Taubin-smoothed. The work is done in short slices so the camera picture never freezes.
4. With several ink colours, the drawing itself is projected onto the mesh as its colour map.
5. three.js renders it with physically based materials. The camera picture is wrapped around the toys as their
   environment, which is why metal and glass show your room.

## Credits

- [three.js](https://threejs.org), MIT licence, bundled in `vendor/` (`vendor/three-LICENSE`).
- Bagel Fat One typeface, SIL Open Font Licence, bundled in `vendor/` (`vendor/BagelFatOne-OFL.txt`).
- Hand tracking for drawing in the air uses MediaPipe, loaded on demand.

## Run it locally

Any static file server works. The camera needs `https://` or `localhost`.

    python -m http.server 8765

- `http://localhost:8765/?demo` skips the start screen, runs a self-check (the tab title reads "demo ok") and spawns sample toys.
- `http://localhost:8765/?demo&fakecam` also feeds a moving test pattern in place of a camera.
