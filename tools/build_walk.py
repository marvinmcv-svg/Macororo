"""Turns one photograph of a room into a small space you can walk in.

  python tools/build_walk.py <media-src> <public/media> <lama_fp32.onnx> <room> [room...]

1. metric depth (Depth Anything V2 Metric Indoor Small, Apache-2.0)
2. objects are found at depth steps and completed to their outlines with Segment Anything (Apache-2.0)
3. the room hidden behind them is completed: geometry by continuing the floor and walls,
   colour by LaMa (Apache-2.0)
4. where there are windows, the view becomes its own distant layer

Writes  <room>.walk (gzip: header + depth grids), <room>-back[-night].webp, <room>-view[-night].webp
Run prepare_media.py first: the night pictures come from it. -v prints timings; WALK_CACHE=dir keeps slow
estimates between runs, WALK_DEBUG=dir writes pictures of the masks. About 2 minutes a room.
"""
import gzip, json, os, struct, sys
from pathlib import Path
import cv2, numpy as np, onnxruntime as ort, torch
from transformers import AutoModelForDepthEstimation, SamModel, SamProcessor
sys.path.insert(0, str(Path(__file__).parent))
from panes import FIX, FLOOR, PANES, WALLS

SRC, OUT, LAMA = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
torch.set_num_threads(2)
o = ort.SessionOptions(); o.intra_op_num_threads = 2
lama = ort.InferenceSession(LAMA, o)
net = AutoModelForDepthEstimation.from_pretrained('depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf').eval()
sam, prep = SamModel.from_pretrained('facebook/sam-vit-base').eval(), SamProcessor.from_pretrained('facebook/sam-vit-base')
K3 = np.ones((3, 3), np.uint8)
near = lambda q, n=1: cv2.dilate(q, K3, iterations=n)
far = lambda q, n=1: cv2.erode(q, K3, iterations=n)

def disparity(im):
    """1/metres"""
    h, w = im.shape[:2]; acc = 0
    for L in (770, 1078):
        k = L / max(h, w); a, b = round(w * k / 14) * 14, round(h * k / 14) * 14
        x = cv2.cvtColor(cv2.resize(im, (a, b), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB) / 255.
        x = ((x - [.485, .456, .406]) / [.229, .224, .225]).transpose(2, 0, 1)[None]
        x = torch.tensor(np.concatenate([x, x[..., ::-1]]), dtype=torch.float32)
        with torch.no_grad(): d = net(x).predicted_depth.numpy()
        for i, e in enumerate((d[0], d[1][:, ::-1])): acc = acc + cv2.resize(1 / e, (w, h), interpolation=cv2.INTER_CUBIC) * (.35 if L == 1078 else .15)
    return acc.astype(np.float32)

def crisp(q):
    """depth steps come out a few pixels wide; make them one"""
    for _ in range(3):
        a, b = near(q, 3), far(q, 3)
        step = a > b * 1.05
        q = np.where(step, np.where(q - b > (a - b) * .5, a * .6 + q * .4, b * .6 + q * .4), q)
    return cv2.medianBlur(q, 5)

def level_plane(q, y0, y1, sign):
    """floor (sign 1) or ceiling (-1). A plane is linear in disparity: q = a u + b v + c. Camera is level, so a ~ 0"""
    h, w = q.shape; rng = np.random.default_rng(3); v, u = np.mgrid[int(h * y0):int(h * y1):6, 0:w:6]
    P = np.c_[u.ravel(), v.ravel(), np.ones(u.size)]; y = q[v, u].ravel(); best = (0, None)
    for _ in range(1500):
        i = rng.integers(0, len(y), 3)
        try: p = np.linalg.solve(P[i], y[i])
        except np.linalg.LinAlgError: continue
        if p[1] * sign <= 0 or abs(p[0]) > abs(p[1]) * .18: continue
        n = (abs(P @ p - y) < .03 * y).sum()
        if n > best[0]: best = (n, p)
    ok = abs(P @ best[1] - y) < .03 * y
    p = np.linalg.lstsq(P[ok], y[ok], rcond=None)[0]
    return p, ok.mean()

def objects(q, plane, flat, reach):
    """pixels in front of something else, up to `reach` px from the step"""
    fl = (abs(q - plane) < .035 * q) | flat
    seed = q > far(q, 2) * 1.07
    behind = np.where(seed, far(q, 3), 0).astype(np.float32); m = seed & ~fl
    behind[~m] = 0
    for _ in range(reach):
        w = cv2.boxFilter((m).astype(np.float32), -1, (3, 3), normalize=False)
        s = cv2.boxFilter(behind, -1, (3, 3), normalize=False)
        cand = (w > 0) & ~m; b = s / np.maximum(w, 1)
        add = cand & (q > b * 1.045) & ~fl
        if not add.any(): break
        behind[add] = b[add]; m |= add
    core = (cv2.dilate(m.astype(np.uint8), K3) > 0) & ~m & (q > cv2.boxFilter(behind, -1, (3, 3), normalize=False) / np.maximum(cv2.boxFilter(m.astype(np.float32), -1, (3, 3), normalize=False), 1) * 1.045) & ~fl
    return m, core

def segments(im):
    """every outline Segment Anything finds from a grid of points"""
    h, w = im.shape[:2]; rgb = im[..., ::-1].copy(); N = 26
    pts = [[(x + .5) * w / N, (y + .5) * h / N] for y in range(N) for x in range(N)]
    i = prep(rgb, return_tensors='pt'); res = []
    with torch.no_grad():
        emb = sam.get_image_embeddings(i['pixel_values']); k = 1024 / max(h, w)
        for a in range(0, len(pts), 64):
            t = torch.tensor(pts[a:a + 64], dtype=torch.float32)[None, :, None] * k
            r = sam(image_embeddings=emb, input_points=t, multimask_output=True)
            mk = r.pred_masks[0]; sc = r.iou_scores[0]
            st = (mk > 1).sum((-1, -2)) / (mk > -1).sum((-1, -2)).clamp(min=1)
            for b, c in ((sc > .86) & (st > .88)).nonzero(): res.append((float(sc[b, c]), mk[b, c].numpy()))
    res.sort(key=lambda x: -x[0]); keep, small = [], []
    for _, x in res:
        b = x > 0
        n = b.sum()
        if n < 12 or any(min(n, k) > .85 * max(n, k) and (b & c).sum() > .85 * (b | c).sum() for c, k in small): continue
        small.append((b, n)); g = cv2.resize(x, (1024, 1024), interpolation=cv2.INTER_LINEAR)[:round(h * k), :round(w * k)]
        keep.append(cv2.resize(g, (w, h), interpolation=cv2.INTER_LINEAR) > 0)
    return keep

def whole(m, segs, q, flat, horizon):
    """complete half-found objects, drop half-found pieces of floor and wall"""
    h, w = m.shape
    fixed = np.zeros_like(m)                                                    # columns, cabinets, walls: they rise well above eye level
    for s in segs:
        ys = np.flatnonzero(s.any(1))
        if ys[0] < horizon * .72 and s.mean() > .002: fixed |= s
    for s in segs:                                                              # ...unless it is clearly a thing standing in front (a plant)
        ys = np.flatnonzero(s.any(1))
        if ys[0] > horizon * .72: fixed &= ~s
    fixed[:int(horizon * .72)] = True
    seed = m & ~fixed; out = seed.copy()
    for s in sorted(segs, key=lambda x: -x.sum()):
        a = s.mean()
        if a > .3: continue
        c = seed[s].mean()
        if fixed[s].mean() > .6: continue
        if flat[s].mean() > .6: out &= ~s
        elif c > .45: out |= s
        elif c < .2 and a > .002: out &= ~(s & ~seed) | seed; out[s] = False
    for s in sorted(segs, key=lambda x: -x.sum()):                              # a cushion that touches the glass is still part of the sofa
        ring = (cv2.dilate(s.astype(np.uint8), K3, iterations=7) > 0) & ~s
        if s.mean() < .03 and out[ring].mean() > .55: out |= s
    return out

def corrected(m, im, n):
    """points set by hand in panes.py: + something the depth steps missed, - something that belongs to the room"""
    h, w = m.shape
    for sign, x, y in FIX.get(n, []):
        if not sign: continue
        def make():
            i = prep(im[..., ::-1].copy(), input_points=[[[x * w, y * h]]], return_tensors='pt')
            with torch.no_grad(): r = sam(**i)
            k = prep.image_processor.post_process_masks(r.pred_masks, i['original_sizes'], i['reshaped_input_sizes'])[0][0].numpy()
            return k[int(r.iou_scores[0, 0].argmax())]
        k = cached(f'{n}-fix-{x}-{y}', make); m = (m | k) if sign > 0 else (m & ~k)
    return m

def level_tops(q, m, segs, horizon):
    """table tops: a level surface has disparity proportional to the distance below the horizon"""
    q = q.copy(); h, w = q.shape; below = np.arange(h)[:, None] - horizon
    for x in sorted((x for x in segs if .0012 < x.mean() < .12 and m[x].mean() > .7), key=lambda x: -x.sum()):
        ys = np.flatnonzero(x.any(1))
        if ys[0] < horizon + h * .04 or (ys[-1] - horizon) / (ys[0] - horizon) < 1.2: continue
        ins = cv2.erode(x.astype(np.uint8), K3, iterations=4) > 0
        if ins.sum() < 200: continue
        k = (q / np.maximum(below, 1))[ins]; a, b, c = np.percentile(k, (12, 50, 88)); z = q[ins]
        if c / a < 1.07 and np.log(c / a) < .35 * np.log(np.percentile(z, 88) / np.percentile(z, 12)): q[x] = np.broadcast_to(b * below, q.shape)[x]
    return q

def pieces(q, m, segs, plane, drop):
    """Split the furniture into pieces, each with one unbroken surface that goes on a little past its outline.
    The page cuts every piece along the outline (label map), so edges are as sharp as the photograph."""
    h, w = q.shape; GROW = 7
    lab = np.zeros((h, w), np.int32); k = 0
    for x in sorted((x for x in segs if .0002 < x.mean() < .25 and m[x].mean() > .7), key=lambda x: -x.sum()):
        k += 1; lab[x & m] = k
    m = m & ~((lab == 0) & (abs(q - plane) < .07 * q))                          # crumbs of floor no outline vouches for
    rest = cv2.morphologyEx((m & (lab == 0)).astype(np.uint8), cv2.MORPH_OPEN, K3); m = m & ((lab > 0) | (rest > 0))
    nc, cc = cv2.connectedComponents((m & (lab == 0)).astype(np.uint8)); lab = np.where(m & (lab == 0), cc + k, lab)
    # hairline gaps between outlines, pinholes
    m = cv2.morphologyEx(np.pad(m, 8).astype(np.uint8), cv2.MORPH_CLOSE, K3, iterations=4)[8:-8, 8:-8]
    n0, c0, st0, _ = cv2.connectedComponentsWithStats(1 - m); m = (m > 0) | np.isin(c0, [i for i in range(1, n0) if st0[i, 4] < 260])
    # outlines leave slivers: give them to the neighbour
    def slivers(lab, least):
        keep = np.zeros_like(m)
        for l in np.unique(lab[lab > 0]):
            n, c, st, _ = cv2.connectedComponentsWithStats((lab == l).astype(np.uint8))
            for i in range(1, n):
                if st[i, 4] >= least: keep |= c == i
        _, idx = cv2.distanceTransformWithLabels((~keep).astype(np.uint8), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
        val = np.zeros(idx.max() + 1, np.int32); val[idx[keep]] = lab[keep]
        return np.where(m, val[idx], 0)
    lab = slivers(lab, 220)
    def surface(a, more=None):
        """depth of one piece, from its inside, on a box a little larger than the piece"""
        ys, xs = np.nonzero(a if more is None else a | more); y0, y1, x0, x1 = max(ys.min() - GROW, 0), min(ys.max() + GROW + 1, h), max(xs.min() - GROW, 0), min(xs.max() + GROW + 1, w)
        b = a[y0:y1, x0:x1]; z = q[y0:y1, x0:x1]
        t = cv2.distanceTransform(np.pad(b, 1).astype(np.uint8), cv2.DIST_L2, 5)[1:-1, 1:-1]
        ins = b & (t > min(7, t.max() * .45))
        big = cv2.dilate(np.where(b, z, 0).astype(np.float32), np.ones((9, 9), np.uint8))
        z = np.where(t.max() < 6, big, z); ins &= z > np.median(z[ins]) * .6
        out = z.copy(); need = ~ins
        for sg in (2.5, 7, 20, 60, 160):
            den = cv2.GaussianBlur(ins.astype(np.float32), (0, 0), sg); num = cv2.GaussianBlur((z * ins).astype(np.float32), (0, 0), sg)
            g = need & (den > (.05 if sg < 160 else 1e-7)); out[g] = (num / np.maximum(den, 1e-9))[g]; need &= ~g
        out[need] = np.median(z[ins])
        out = np.where(ins, out, cv2.blur(out, (5, 5))).astype(np.float32)
        return (y0, y1, x0, x1), out
    for _ in range(3):                                                          # pieces that touch without a step are one piece
        ids = [int(l) for l in np.unique(lab) if l]; full = {l: surface(lab == l) for l in ids}; root = {l: l for l in ids}
        def top(l):
            while root[l] != l: l = root[l]
            return l
        pairs = {}
        for A, B in ((lab[:, :-2], lab[:, 2:]), (lab[:-2], lab[2:])):
            t = (A != B) & (A > 0) & (B > 0); yy, xx = np.nonzero(t)
            for y, x, c, d in zip(yy, xx, A[t], B[t]): pairs.setdefault((min(c, d), max(c, d)), []).append((y, x))
        def val(l, pts):
            (y0, y1, x0, x1), z = full[l]; P = np.array(pts); return z[np.clip(P[:, 0] - y0, 0, y1 - y0 - 1), np.clip(P[:, 1] - x0, 0, x1 - x0 - 1)]
        n = 0
        for (c, d), pts in pairs.items():
            if len(pts) < 6: continue
            e = np.abs(np.log(val(int(c), pts) / val(int(d), pts)))
            if np.percentile(e, 70) < .13 and top(int(c)) != top(int(d)): root[top(int(c))] = top(int(d)); n += 1
        lut = np.zeros(lab.max() + 1, np.int32)
        for l in ids: lut[l] = top(l)
        lab = lut[lab]
        if not n: break
    for x, y in drop: lab[lab == lab[int(y * h), int(x * w)]] = 0
    nc, cc, st, _ = cv2.connectedComponentsWithStats((lab > 0).astype(np.uint8)); lab[np.isin(cc, [i for i in range(1, nc) if st[i, 4] < 200])] = 0
    m = lab > 0
    ids = [int(l) for l in np.unique(lab) if l]
    assert len(ids) < 255, len(ids)
    # the outermost pixel of an outline is half background
    thin = cv2.erode(m.astype(np.uint8), K3) > 0; fat = cv2.dilate(cv2.erode(m.astype(np.uint8), K3, iterations=4), K3, iterations=6) > 0
    # what a nearer piece hides of a farther one (a vase in front of the sofa): goes on behind it
    Z = np.zeros((h, w), np.float32); full = {l: surface(lab == l) for l in ids}
    for l in ids: (y0, y1, x0, x1), z = full[l]; t = lab[y0:y1, x0:x1] == l; Z[y0:y1, x0:x1][t] = z[t]
    hid = np.zeros((h, w), np.uint8); best = np.zeros((h, w), np.float32)
    kern = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (91, 91))
    for i, l in enumerate(ids, 1):
        a = lab == l
        if a.mean() < .002: continue
        c = cv2.morphologyEx(np.pad(a, 92).astype(np.uint8), cv2.MORPH_CLOSE, kern)[92:-92, 92:-92] > 0
        d = np.zeros((h, w), np.float32); (y0, y1, x0, x1), z = surface(a, c); d[y0:y1, x0:x1] = z
        t = c & m & ~a & (Z > d * 1.04)
        t = cv2.morphologyEx(t.astype(np.uint8), cv2.MORPH_OPEN, K3, iterations=2) > 0
        t = (cv2.morphologyEx((t | a).astype(np.uint8), cv2.MORPH_CLOSE, K3, iterations=6) > 0) & ~a & c & m & (d > best); hid[t] = i; best[t] = d[t]
    res = np.zeros((h, w), np.uint8); boxes = []
    for i, l in enumerate(ids, 1):
        a = lab == l; boxes.append(surface(a, hid == i)); res[a & (thin | ~fat)] = i
    return res, hid, boxes

def cached(name, make):
    """WALK_CACHE=dir keeps the slow estimates between runs"""
    d = os.environ.get('WALK_CACHE')
    if not d: return make()
    f = Path(d) / f'{name}.npy'
    if not f.exists(): np.save(f, make())
    return np.load(f)

def fill(q, hole, ignore, plane):
    """harmonic continuation (keeps planes planar), coarse to fine"""
    known = (~hole & ~ignore).astype(np.float32)
    def solve(v, k, depth):
        h, w = v.shape
        if min(h, w) < 6: return np.full_like(v, (v * k).sum() / max(k.sum(), 1e-6))
        k2 = cv2.resize(k, ((w + 1) // 2, (h + 1) // 2), interpolation=cv2.INTER_AREA)
        v2 = cv2.resize(v * k, k2.shape[::-1], interpolation=cv2.INTER_AREA) / np.maximum(k2, 1e-6)
        up = cv2.resize(solve(v2 * (k2 > 0), (k2 > 0).astype(np.float32), depth + 1), (w, h), interpolation=cv2.INTER_LINEAR)
        x = np.where(k > 0, v, up)
        for _ in range(60): x = np.where(k > 0, v, cv2.blur(x, (3, 3)))
        return x
    x = solve(q, known, 0)
    return np.minimum(np.maximum(x, np.minimum(plane, q)), q)

def paint(im, mask, size=900):
    """LaMa in overlapping 512 px tiles"""
    h, w = im.shape[:2]; k = size / max(h, w); W, H = max(512, round(w * k)), max(512, round(h * k))
    a = cv2.resize(im, (W, H), interpolation=cv2.INTER_AREA); m = (cv2.resize(mask.astype(np.float32), (W, H), interpolation=cv2.INTER_AREA) > .01).astype(np.float32)
    acc = np.zeros((H, W, 3), np.float32); ws = np.zeros((H, W, 1), np.float32)
    t = np.minimum(np.arange(512), 511 - np.arange(512)) / 128; t = np.clip(t, .02, 1); tw = (t[:, None] * t[None])[..., None].astype(np.float32)
    pos = lambda n: sorted({round(x) for x in np.linspace(0, n - 512, max(1, int(np.ceil((n - 512) / 300)) + 1))})
    for y in pos(H):
        for x in pos(W):
            if not m[y:y + 512, x:x + 512].any(): acc[y:y + 512, x:x + 512] += a[y:y + 512, x:x + 512] * tw; ws[y:y + 512, x:x + 512] += tw; continue
            i = a[y:y + 512, x:x + 512, ::-1].transpose(2, 0, 1)[None].astype(np.float32) / 255
            r = lama.run(None, {'image': i, 'mask': m[None, None, y:y + 512, x:x + 512]})[0][0].transpose(1, 2, 0)[..., ::-1]
            if r.max() < 3: r = r * 255
            acc[y:y + 512, x:x + 512] += r * tw; ws[y:y + 512, x:x + 512] += tw
    r = cv2.resize(acc / ws, (w, h), interpolation=cv2.INTER_CUBIC)
    s = cv2.GaussianBlur(cv2.dilate(mask.astype(np.float32), K3, iterations=2), (0, 0), 1.2)[..., None]
    return np.clip(im * (1 - s) + r * s, 0, 255)

def webp(name, im, q, width=None):
    if width: im = cv2.resize(im, (width, round(im.shape[0] * width / im.shape[1])), interpolation=cv2.INTER_AREA)
    cv2.imwrite(str(OUT / f'{name}.webp'), im.astype(np.uint8), [cv2.IMWRITE_WEBP_QUALITY, q])

def build(n):
    im = cv2.imread(str(SRC / f'{n}.webp')); h, w = im.shape[:2]
    import time; T = [time.time()]; lap = lambda x: (T.append(time.time()), '-v' in sys.argv and print(f'   {x} {T[-1]-T[-2]:.0f}s', flush=True))
    q = raw = crisp(cached(f'{n}-depth', lambda: disparity(im))); p, share = level_plane(q, .55, 1, 1); c, cs = level_plane(q, 0, .2, -1)
    v, u = np.mgrid[0:h, 0:w].astype(np.float32); plane = np.maximum(p[0] * u + p[1] * v + p[2], 0).astype(np.float32)
    horizon = float(-(p[0] * w / 2 + p[2]) / p[1])
    EYE = 1.5
    f = float(np.clip(1 / (EYE * p[1]), w * .42, w * 1.0))
    lap('depth')
    ceil = c[0] * u + c[1] * v + c[2]
    flat = (abs(q - ceil) < .06 * q) & (v < horizon)
    glass = np.zeros((h, w), np.float32)
    for wall in WALLS.get(n, []):                                               # a glazed wall is one vertical plane
        g = np.zeros((h, w), np.uint8); cv2.fillPoly(g, [np.int32(x) for x in wall], 1)
        up = (g > 0) & (v < horizon + h * .06)
        k = np.linalg.lstsq(np.c_[u[up], np.ones(up.sum())], q[up], rcond=None)[0]
        for _ in range(4):                                                      # ignore furniture and leaks
            e = q[up] - (k[0] * u[up] + k[1]); ok = abs(e) < np.percentile(abs(e), 70)
            k = np.linalg.lstsq(np.c_[u[up][ok], np.ones(ok.sum())], q[up][ok], rcond=None)[0]
        hull = np.zeros((h, w), np.uint8); cv2.fillConvexPoly(hull, cv2.convexHull(np.int32([x for y in wall for x in y])), 1)
        span = cv2.dilate(hull, np.ones((25, 25), np.uint8)) > 0; plate = k[0] * u + k[1]
        on = span & (q < plate * 1.1) & (q > plate * .8)
        flat |= on; q = np.where(on, plate, q).astype(np.float32)
        cv2.fillPoly(glass, [np.int32(x) for x in wall], 1., cv2.LINE_AA)
    ground = np.zeros((h, w), np.uint8)
    if n in FLOOR: cv2.fillPoly(ground, [np.int32(np.array(FLOOR[n]) * (w, h))], 1)
    ground = ground > 0; flat |= ground; q = np.where(ground, np.maximum(plane, q.min()), q).astype(np.float32)
    m, core = objects(q, plane, flat, max(h, w) // 6)
    segs = list(cached(f'{n}-segments', lambda: np.array(segments(im)))); m = whole(m, segs, q, flat, horizon)
    m = corrected(m, im, n) & ~ground
    lap('segments')
    m = cv2.morphologyEx(m.astype(np.uint8), cv2.MORPH_CLOSE, K3, iterations=3)
    nc, lab, st, _ = cv2.connectedComponentsWithStats(m); m = np.isin(lab, [i for i in range(1, nc) if st[i, 4] > 150])
    core &= ~m
    hole = cv2.dilate(m.astype(np.uint8), K3, iterations=5) > 0
    back = fill(q, hole, cv2.dilate(core.astype(np.uint8), K3, iterations=6) > 0, plane)
    lab, hid, boxes = pieces(level_tops(np.where(m, raw, q), m, segs, horizon), m, segs, plane, [(x, y) for k, x, y in FIX.get(n, []) if not k])
    lap('fill')
    # furniture: a 4 px grid for each piece; room: an 8 px grid, everywhere
    F, B = 4, 8
    # the room goes on past the frame: PX, PY px of continued floor, walls and ceiling
    PX, PY = int(w * .22) // B * B, int(h * .2) // B * B
    v2, u2 = np.mgrid[-PY:h + PY, -PX:w + PX].astype(np.float32)
    big = cv2.copyMakeBorder(cv2.blur(back, (5, 5)), PY, PY, PX, PX, cv2.BORDER_REPLICATE)
    out = (u2 < 0) | (v2 < 0) | (u2 >= w) | (v2 >= h)
    big = np.where(out, np.maximum(big, np.maximum(p[0] * u2 + p[1] * v2 + p[2], np.where(cs > .5, c[0] * u2 + c[1] * v2 + c[2], 0))), big).astype(np.float32)
    big = np.where(out, cv2.GaussianBlur(big, (0, 0), 5), big)
    bq = big[::B, ::B]; bh, bw = bq.shape
    top = float(max([q.max(), big.max()] + [z.max() for _, z in boxes])) * 1.001; U = lambda x: np.round(x / top * 8190).astype(np.int32)
    delta = lambda g: np.diff(g, axis=1, prepend=0).astype('<i2').tobytes()
    tiles, parts = [], []
    for (y0, y1, x0, x1), z in boxes:
        x0 = x0 // F * F; y0 = y0 // F * F; gw, gh = (x1 - x0 - 1) // F + 2, (y1 - y0 - 1) // F + 2
        i = np.uint8(len(tiles) + 1); (by0, by1, bx0, bx1), _ = boxes[len(tiles)]
        yy = np.clip(np.arange(gh) * F + y0 - by0, 0, z.shape[0] - 1); xx = np.clip(np.arange(gw) * F + x0 - bx0, 0, z.shape[1] - 1)
        near_it = cv2.dilate(np.pad(((lab == i) | (hid == i)).astype(np.uint8), ((0, 2 * F), (0, 2 * F))), np.ones((2 * F + 1, 2 * F + 1), np.uint8))
        on = near_it[np.minimum(np.arange(gh) * F + y0, h + F - 1)[:, None], np.minimum(np.arange(gw) * F + x0, w + F - 1)[None]] > 0
        tiles.append(delta(np.where(on, np.maximum(U(z[yy][:, xx]), 1), 0))); parts.append([int(x0), int(y0), int(gw), int(gh)])
    head = json.dumps(dict(w=w, h=h, f=round(f, 1), cx=w / 2, cy=round(horizon, 1), eye=EYE, top=top, F=F, parts=parts, B=[bw, bh, B, PX, PY], glass=n in PANES, hidden=bool(hid.any()))).encode()
    head += b' ' * (-len(head) % 4)
    blob = gzip.compress(struct.pack('<I', len(head)) + head + delta(U(bq)) + b''.join(tiles) + np.diff(lab, axis=1, prepend=np.uint8(0)).tobytes() + np.diff(hid, axis=1, prepend=np.uint8(0)).tobytes(), 9)
    (OUT / f'{n}.walk').write_bytes(blob)
    print(f'{n}: floor {share:.0%} ceiling {cs:.0%} horizon {horizon/h:.2f} f {f:.0f} (hfov {2*np.degrees(np.arctan(w/2/f)):.0f}) raw f {1/(EYE*p[1]):.0f} z {1/q.max():.1f}-{1/q.min():.1f} m  objects {m.mean():.0%}  {len(blob)//1024} KB', flush=True)
    for sfx in (('',) if os.environ.get('DRAFT') else ('', '-night')):
        s = im if not sfx else cv2.imread(str(OUT / f'{n}-night.webp'))
        if s is None: continue
        pad = lambda x, v=0: cv2.copyMakeBorder(x, PY, PY, PX, PX, cv2.BORDER_CONSTANT, value=v)
        # without the small things in front
        if hid.any(): webp(f'{n}-hidden{sfx}', np.where((cv2.dilate((hid > 0).astype(np.uint8), K3, iterations=9) > 0)[..., None], paint(s, cv2.dilate((hid > 0).astype(np.uint8), K3, iterations=4) > 0), 128), 78)
        b = cv2.copyMakeBorder(paint(s, hole), PY, PY, PX, PX, cv2.BORDER_REFLECT)
        webp(f'{n}-back{sfx}', np.dstack([b, 255 * (1 - pad(glass))]) if n in PANES else b, 80, 1600)
        if n in PANES:
            wall = (cv2.erode(glass, K3, iterations=6) < 1) | hole
            # past what the panes show, the view is mirrored; LaMa bridges the mullions
            x = s.copy(); rows = [np.flatnonzero(~r) for r in wall]; good = [i for i, r in enumerate(rows) if len(r) > w * .12]
            for y in range(h):
                r = rows[min(good, key=lambda g: abs(g - y))]; src = s[min(good, key=lambda g: abs(g - y))]
                j = np.searchsorted(r, np.arange(w)); lo, hi = r[np.clip(j - 1, 0, len(r) - 1)], r[np.clip(j, 0, len(r) - 1)]
                e = np.where(np.arange(w) - lo < hi - np.arange(w), lo, hi); e = np.where(np.arange(w) < r[0], r[0], np.where(np.arange(w) > r[-1], r[-1], e))
                mir = np.clip(2 * e - np.arange(w), r[0], r[-1]); mir = r[np.clip(np.searchsorted(r, mir), 0, len(r) - 1)]
                x[y] = np.where((wall[y] | (y not in good))[:, None], src[mir], s[y])
            low = np.arange(h)[:, None, None] > max(good); x = np.where(low, cv2.GaussianBlur(x, (0, 0), 90, sigmaY=1), x)
            x = np.where(wall[..., None], cv2.GaussianBlur(x, (0, 0), 1.5), x).astype(np.uint8)
            close = wall & (cv2.dilate((~wall).astype(np.uint8), np.ones((23, 23), np.uint8)) > 0)
            webp(f'{n}-view{sfx}', paint(x, close, 700), 78, 1000)
    lap('paint')
    dbg = os.environ.get('WALK_DEBUG')
    if dbg:
        t = cv2.applyColorMap((255 * np.clip(back / np.percentile(q, 99), 0, 1)).astype(np.uint8), cv2.COLORMAP_TURBO)
        col = np.random.default_rng(4).integers(60, 255, (256, 3)); mm = im.copy(); mm[lab > 0] = mm[lab > 0] * .5 + col[lab[lab > 0]] * .5
        cv2.imwrite(f'{dbg}/{n}_m.png', cv2.resize(mm, (1100, 1100 * h // w)))
        pa = [mm, t, cv2.imread(str(OUT / f'{n}-back.webp'))] + ([cv2.imread(str(OUT / f'{n}-view.webp'))] if n in PANES else [])
        cv2.imwrite(f'{dbg}/{n}_v.png', np.hstack([cv2.resize(x[..., :3], (600, 600 * h // w)) for x in pa]))

for n in sys.argv[4:]:
    if n != '-v': build(n)
