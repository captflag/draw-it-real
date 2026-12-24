"""Train the doodle recogniser and write it out for the app.

A small convolutional network, written in plain numpy (no ML library needed), trained on the doodles fetched by
fetch_doodles.py. The drawing is turned into a 28x28 picture by raster(); core.js has the same raster() and the
same network maths, and tests/ checks the two agree on the fixtures written here.

Usage: python train_recogniser.py <doodles folder> <app folder> [epochs]
Writes <app folder>/recogniser.bin, recogniser.json and tests/recogniser.fixtures.json.
"""
import base64, json, os, sys, time
import numpy as np

SIZE, BOX, HALF = 28, 22.0, 1.25     # picture size, how big the drawing is made inside it, line half-width incl. soft edge
GRID = np.stack(np.meshgrid(np.arange(SIZE) + 0.5, np.arange(SIZE) + 0.5), -1).reshape(-1, 2).astype(np.float32)   # pixel centres, row by row


def raster(drawing):
    """drawing: list of strokes, each [xs, ys]. Returns SIZE*SIZE values 0..1: the strokes as soft lines, centred and scaled to fit."""
    pts = [np.stack([np.asarray(s[0], np.float32), np.asarray(s[1], np.float32)], 1) for s in drawing if len(s[0]) > 1]
    if not pts:
        return np.zeros(SIZE * SIZE, np.float32)
    every = np.concatenate(pts)
    lo, hi = every.min(0), every.max(0)
    k = BOX / max(float((hi - lo).max()), 1e-6)
    off = SIZE / 2 - (lo + hi) / 2 * k
    a = np.concatenate([p[:-1] for p in pts]) * k + off
    d = np.concatenate([p[1:] for p in pts]) * k + off - a
    u = np.clip(((GRID[None] - a[:, None]) * d[:, None]).sum(2) / ((d * d).sum(1)[:, None] + 1e-9), 0, 1)
    dist = np.hypot(GRID[None, :, 0] - a[:, None, 0] - u * d[:, None, 0], GRID[None, :, 1] - a[:, None, 1] - u * d[:, None, 1]).min(0)
    return np.clip(HALF - dist, 0, 1).astype(np.float32)


# ---------- the network: conv 3x3 (16) - pool - conv 3x3 (32) - pool - dense (160) - dense (classes) ----------
def windows(x):
    """x: (N, H, W, C) -> every 3x3 neighbourhood as a row: (N*H*W, 9*C), zero padded at the border."""
    n, h, w, c = x.shape
    p = np.pad(x, ((0, 0), (1, 1), (1, 1), (0, 0)))
    v = np.lib.stride_tricks.sliding_window_view(p, (3, 3), axis=(1, 2))        # (N, H, W, C, 3, 3)
    return np.ascontiguousarray(v.transpose(0, 1, 2, 4, 5, 3)).reshape(n * h * w, 9 * c)   # rows ordered ky, kx, channel


def unwindows(cols, shape):
    """The reverse of windows() for gradients: add every row back onto the pixels it came from."""
    n, h, w, c = shape
    cols = cols.reshape(n, h, w, 3, 3, c)
    p = np.zeros((n, h + 2, w + 2, c), cols.dtype)
    for ky in range(3):
        for kx in range(3):
            p[:, ky:ky + h, kx:kx + w] += cols[:, :, :, ky, kx]
    return p[:, 1:-1, 1:-1]


def pool(x):
    n, h, w, c = x.shape
    v = x.reshape(n, h // 2, 2, w // 2, 2, c)
    out = v.max((2, 4))
    return out, (v == out[:, :, None, :, None]).astype(x.dtype)                  # mask: where each maximum came from


def unpool(dout, mask):
    n, h, _, w, _, c = mask.shape
    count = mask.sum((2, 4), keepdims=True)                                      # ties share the gradient
    return (mask / count * dout[:, :, None, :, None]).reshape(n, h * 2, w * 2, c)


def forward(W, x, drop=0.0, rng=None):
    """x: (N, 784). Returns scores (N, classes) and what backward() needs."""
    n = x.shape[0]
    x0 = x.reshape(n, SIZE, SIZE, 1)
    c1 = windows(x0)
    a1 = np.maximum(c1 @ W['k1'] + W['b1'], 0).reshape(n, SIZE, SIZE, -1)
    p1, m1 = pool(a1)
    c2 = windows(p1)
    a2 = np.maximum(c2 @ W['k2'] + W['b2'], 0).reshape(n, SIZE // 2, SIZE // 2, -1)
    p2, m2 = pool(a2)
    f = p2.reshape(n, -1)
    h = np.maximum(f @ W['w3'] + W['b3'], 0)
    keep = None
    if drop:
        keep = (rng.random(h.shape) >= drop).astype(np.float32) / (1 - drop)
        h = h * keep
    return h @ W['w4'] + W['b4'], (x0, c1, a1, m1, p1, c2, a2, m2, p2, f, h, keep)


def backward(W, cache, dscore):
    x0, c1, a1, m1, p1, c2, a2, m2, p2, f, h, keep = cache
    g = {'w4': h.T @ dscore, 'b4': dscore.sum(0)}
    dh = dscore @ W['w4'].T
    if keep is not None:
        dh = dh * keep
    dh = dh * (h > 0)
    g['w3'], g['b3'] = f.T @ dh, dh.sum(0)
    da2 = unpool((dh @ W['w3'].T).reshape(p2.shape), m2) * (a2 > 0)
    d2 = da2.reshape(-1, da2.shape[-1])
    g['k2'], g['b2'] = c2.T @ d2, d2.sum(0)
    da1 = unpool(unwindows(d2 @ W['k2'].T, p1.shape), m1) * (a1 > 0)
    d1 = da1.reshape(-1, da1.shape[-1])
    g['k1'], g['b1'] = c1.T @ d1, d1.sum(0)
    return g


def init(classes, rng):
    he = lambda fan_in, *shape: (rng.standard_normal(shape) * np.sqrt(2 / fan_in)).astype(np.float32)
    return {'k1': he(9, 9, 16), 'b1': np.zeros(16, np.float32), 'k2': he(144, 144, 32), 'b2': np.zeros(32, np.float32),
            'w3': he(1568, 1568, 160), 'b3': np.zeros(160, np.float32), 'w4': he(160, 160, classes), 'b4': np.zeros(classes, np.float32)}


def gradient_check():
    """The hand-written backward() must match numbers obtained by nudging weights. Run once before training."""
    rng = np.random.default_rng(0)
    W = {k: v.astype(np.float64) for k, v in init(5, rng).items()}
    x, y = rng.random((3, SIZE * SIZE)), np.array([0, 3, 4])
    def loss():
        s, cache = forward(W, x)
        s = s - s.max(1, keepdims=True)
        p = np.exp(s) / np.exp(s).sum(1, keepdims=True)
        return -np.log(p[np.arange(3), y]).mean(), p, cache
    _, p, cache = loss()
    p[np.arange(3), y] -= 1
    g = backward(W, cache, p / 3)
    for name in W:
        for _ in range(4):
            i = tuple(rng.integers(0, s) for s in W[name].shape)
            old = W[name][i]
            W[name][i] = old + 1e-5; up = loss()[0]
            W[name][i] = old - 1e-5; down = loss()[0]
            W[name][i] = old
            numeric = (up - down) / 2e-5
            assert abs(numeric - g[name][i]) < 1e-6 + 1e-4 * abs(numeric), (name, i, numeric, g[name][i])


def quantise(W):
    """Weights as whole numbers -127..127 plus one scale each (a quarter of the size); biases stay as they are."""
    q = {}
    for name in ('k1', 'k2', 'w3', 'w4'):
        scale = float(np.abs(W[name]).max()) / 127
        q[name] = (np.round(W[name] / scale).astype(np.int8), scale)
    return q


def dequantised(W, q):
    out = dict(W)
    for name, (ints, scale) in q.items():
        out[name] = ints.astype(np.float32) * scale
    return out


def main():
    data_dir, app_dir = sys.argv[1], sys.argv[2]
    epochs = int(sys.argv[3]) if len(sys.argv) > 3 else 10
    here = os.path.dirname(os.path.abspath(__file__))
    classes = json.load(open(os.path.join(here, 'classes.json'), encoding='utf-8'))
    labels = list(classes['library']) + classes['other']
    gradient_check()
    print('gradient check ok', flush=True)

    cache = os.path.join(data_dir, '_pictures.npz')
    if os.path.exists(cache) and list(np.load(cache)['labels']) == labels:
        z = np.load(cache)
        X, Y = z['X'], z['Y']
    else:
        xs, ys, t0 = [], [], time.time()
        for i, name in enumerate(labels):
            drawings = json.load(open(os.path.join(data_dir, name + '.json')))
            xs.append(np.stack([raster(d) for d in drawings]))
            ys.append(np.full(len(drawings), i, np.int16))
            print(f'pictures {i + 1}/{len(labels)} {name} {len(drawings)}  {time.time() - t0:.0f}s', flush=True)
        X, Y = (np.concatenate(xs) * 255).astype(np.uint8), np.concatenate(ys)
        np.savez_compressed(cache, X=X, Y=Y, labels=np.array(labels))
    rng = np.random.default_rng(1)
    order = rng.permutation(len(X))
    held = order[:len(labels) * 200]                       # never trained on: about 200 per class
    train = order[len(held):]
    print(f'{len(train)} to train on, {len(held)} held out, {len(labels)} classes', flush=True)

    W = init(len(labels), rng)
    m = {k: np.zeros_like(v) for k, v in W.items()}
    v = {k: np.zeros_like(v) for k, v in W.items()}
    step, batch = 0, 128

    def scores(Wx, idx):
        out = []
        for s in range(0, len(idx), 1000):
            out.append(forward(Wx, X[idx[s:s + 1000]].astype(np.float32) / 255)[0])
        return np.concatenate(out)

    def report(Wx, tag):
        s = scores(Wx, held)
        top = np.argsort(-s, 1)[:, :3]
        y = Y[held]
        lib = y < len(classes['library'])
        t1, t3 = (top[:, 0] == y), (top == y[:, None]).any(1)
        print(f'{tag}: top-1 {t1.mean():.3f}  top-3 {t3.mean():.3f}   library classes only: top-1 {t1[lib].mean():.3f}  top-3 {t3[lib].mean():.3f}', flush=True)
        return s

    for epoch in range(epochs):
        t0, lr, total = time.time(), 2e-3 * 0.5 ** (epoch // 3), 0.0
        rng.shuffle(train)
        for s in range(0, len(train) - batch + 1, batch):
            idx = train[s:s + batch]
            x = X[idx].astype(np.float32).reshape(-1, SIZE, SIZE) / 255
            dy, dx = rng.integers(-2, 3, 2)                 # the same small nudge for the whole batch: cheap, and enough variety
            x = np.roll(x, (dy, dx), (1, 2))
            if dy > 0: x[:, :dy] = 0
            if dy < 0: x[:, dy:] = 0
            if dx > 0: x[:, :, :dx] = 0
            if dx < 0: x[:, :, dx:] = 0
            sc, cachef = forward(W, x.reshape(len(idx), -1), 0.3, rng)
            sc -= sc.max(1, keepdims=True)
            p = np.exp(sc); p /= p.sum(1, keepdims=True)
            y = Y[idx].astype(np.int64)
            total += -np.log(p[np.arange(len(idx)), y] + 1e-9).sum()
            p[np.arange(len(idx)), y] -= 1
            g = backward(W, cachef, p / len(idx))
            step += 1
            for k in W:                                     # Adam
                m[k] = 0.9 * m[k] + 0.1 * g[k]
                v[k] = 0.999 * v[k] + 0.001 * g[k] * g[k]
                W[k] -= (lr * (m[k] / (1 - 0.9 ** step)) / (np.sqrt(v[k] / (1 - 0.999 ** step)) + 1e-8)).astype(np.float32)
            if s % (batch * 400) == 0:
                print(f'  epoch {epoch + 1} {s}/{len(train)} loss {total / (s + batch):.3f} {time.time() - t0:.0f}s', flush=True)
        report(W, f'epoch {epoch + 1} ({time.time() - t0:.0f}s, loss {total / len(train):.3f})')
        np.savez(os.path.join(data_dir, '_weights.npz'), **W)

    q = quantise(W)
    Wq = dequantised(W, q)
    s = report(Wq, 'as shipped (whole-number weights)')

    # how sure must it be before swapping a drawing for a model? Count wrong swaps among drawings that have no model.
    e = np.exp(s - s.max(1, keepdims=True)); prob = e / e.sum(1, keepdims=True)
    top, conf, y = prob.argmax(1), prob.max(1), Y[held]
    n_lib = len(classes['library'])
    for t in (0.3, 0.4, 0.5, 0.6, 0.7, 0.8):
        swap = (top < n_lib) & (conf >= t)
        print(f'threshold {t}: swaps {swap[y < n_lib].mean():.2f} of library drawings (right model {(swap & (top == y))[y < n_lib].mean():.2f}), '
              f'wrongly swaps {swap[y >= n_lib].mean():.3f} of the others', flush=True)

    blob = b''.join(q[name][0].tobytes() for name in ('k1', 'k2', 'w3', 'w4'))
    open(os.path.join(app_dir, 'recogniser.bin'), 'wb').write(blob)
    meta = {'size': SIZE, 'box': BOX, 'half': HALF, 'labels': labels, 'library': classes['library'],
            'weights': [{'name': n, 'shape': list(q[n][0].shape), 'scale': q[n][1]} for n in ('k1', 'k2', 'w3', 'w4')],
            'biases': {n: [round(float(b), 6) for b in W[n]] for n in ('b1', 'b2', 'b3', 'b4')}}
    json.dump(meta, open(os.path.join(app_dir, 'recogniser.json'), 'w'), separators=(',', ':'))

    # fixtures: a few held-out doodles with the answers this script gets, so the JavaScript port can be checked against them
    fixtures = []
    by_name = {}
    for name in ['car', 'truck', 'house', 'tree', 'apple', 'pizza', 'cactus', 'bicycle', 'cat', 'star', 'face', 'circle']:
        by_name[name] = json.load(open(os.path.join(data_dir, name + '.json')))[-3:]       # the last ones in each file
    for name, drawings in by_name.items():
        for d in drawings:
            pic = raster(d)
            sc = forward(Wq, pic[None])[0][0]
            fixtures.append({'label': name, 'drawing': d, 'picture_sum': round(float(pic.sum()), 4),
                             'picture_b64': base64.b64encode((pic * 255).round().astype(np.uint8).tobytes()).decode(),
                             'top3': [labels[i] for i in np.argsort(-sc)[:3]], 'scores': [round(float(x), 4) for x in sc]})
    os.makedirs(os.path.join(app_dir, 'tests'), exist_ok=True)
    json.dump({'fixtures': fixtures}, open(os.path.join(app_dir, 'tests', 'recogniser.fixtures.json'), 'w'), separators=(',', ':'))
    print('wrote recogniser.bin', len(blob), 'bytes, recogniser.json, and', len(fixtures), 'fixtures', flush=True)


if __name__ == '__main__':
    main()
