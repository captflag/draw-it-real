# Draw it real

Draw on your camera with a finger. Your drawing puffs up into a 3D toy you can grab, throw and film.

**Open it:** https://captflag.github.io/draw-it-real/ (Safari on iPhone, Chrome on Android or a computer).

## What you can do

- **Draw** on the camera picture. A closed outline becomes a solid shape, an open line becomes a tube, and several strokes make one toy.
- **Make it real** inflates the drawing into a 3D object that reflects your actual room.
- **Grab** a toy to carry it, **throw** it, or **tap** it to make it jump and twirl.
- **Look and colour:** plastic, clay, metal, glass or jelly, in eight colours.
- **Record** up to 60 seconds and save or share the video. The buttons are not in the video.
- **Draw in the air** (hand button): pinch thumb and finger in front of the camera.

The camera picture stays on your device. Nothing is uploaded.

## How it works

`index.html` is the page and its styling; `app.js` is everything else. There is no build step.

1. The strokes are painted onto a 96×96 grid.
2. A Poisson solve inside that silhouette gives the thickness at every point, so a drawn circle becomes a true sphere.
3. Marching cubes turns that into a closed mesh, and Taubin smoothing irons out the grid.
4. three.js renders it with physically based materials. The camera picture is wrapped around the toys as their
   environment, which is why metal and glass show your room.

## Run it locally

Any static file server works. The camera needs `https://` or `localhost`.

    python -m http.server 8765

- `http://localhost:8765/?demo` skips the start screen, runs a self-check (the tab title reads "demo ok") and spawns sample toys.
- `http://localhost:8765/?demo&fakecam` also feeds a moving test pattern in place of a camera.
