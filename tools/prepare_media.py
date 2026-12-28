"""Derives the web media from the original project photos and footage in media-src.

  python tools/prepare_media.py <originals dir> <output dir> <depth-anything-v2 .onnx> [part]

Per photo it writes  <name>.webp (day) · <name>-golden.webp · <name>-night.webp · <name>-depth.webp
Needs: numpy, opencv-python-headless, scipy, onnxruntime, ffmpeg.
"""
import subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import cv2, numpy as np, onnxruntime as ort

SRC, OUT, MODEL = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
PART = sys.argv[4] if len(sys.argv) > 4 else 'all'   # aerial | street | rooms | podium | city | footage
OUT.mkdir(parents=True, exist_ok=True)
rng = np.random.default_rng(1617)
opts = ort.SessionOptions(); opts.intra_op_num_threads = 2
net = ort.InferenceSession(MODEL, opts) if PART in ('all', 'street', 'rooms') else None
load = lambda n: cv2.imread(str(SRC / f'{n}.webp'))
def save(n, im, q=82): cv2.imwrite(str(OUT / f'{n}.webp'), np.clip(im, 0, 255).astype(np.uint8), [cv2.IMWRITE_WEBP_QUALITY, q])
f32 = lambda im: im.astype(np.float32) / 255
lum = lambda x: (x @ np.array([.114, .587, .299], np.float32))[..., None]
bgr = lambda h: np.array([int(h[i:i+2], 16) / 255 for i in (5, 3, 1)], np.float32)
soft = lambda m, s: cv2.GaussianBlur(m.astype(np.float32), (0, 0), s)
ss = lambda a, b, x: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))

def depth(im):
    """0 = far, 1 = near"""
    h, w = im.shape[:2]; k = 700 / max(h, w)
    iw, ih = round(w * k / 14) * 14, round(h * k / 14) * 14
    x = f32(cv2.cvtColor(cv2.resize(im, (iw, ih), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB))
    x = ((x - [.485, .456, .406]) / [.229, .224, .225]).transpose(2, 0, 1)[None].astype(np.float32)
    d = net.run(None, {net.get_inputs()[0].name: x})[0].squeeze()
    d = (d - d.min()) / (d.max() - d.min())
    return cv2.resize(d, (w, h), interpolation=cv2.INTER_CUBIC)

def clone(im, box, shift, feather=14):
    """cover box (x0,y0,x1,y1) with the texture found `shift` px away"""
    x0, y0, x1, y1 = box; h, w = im.shape[:2]
    m = np.zeros((h, w), np.float32); m[y0:y1, x0:x1] = 1; m = soft(m, feather / 2)[..., None]
    M = np.float32([[1, 0, -shift[0]], [0, 1, -shift[1]]])
    return (im * (1 - m) + cv2.warpAffine(im, M, (w, h), borderMode=cv2.BORDER_REFLECT) * m).astype(np.uint8)

def lines(im, polys, width, r=5):
    m = np.zeros(im.shape[:2], np.uint8)
    for p in polys: cv2.polylines(m, [np.int32(p)], False, 255, width)
    return cv2.inpaint(im, m, r, cv2.INPAINT_TELEA)

def sprinkle(shape, mask, n, rmin, rmax, warm=.75):
    """point lights (city at night), larger towards the bottom of the frame"""
    h, w = shape; out = np.zeros((h, w, 3), np.float32)
    ys, xs = np.nonzero(mask)
    if not len(ys): return out
    for i in rng.integers(0, len(ys), n):
        t = ys[i] / h; r = rmin + (rmax - rmin) * t * rng.random()
        c = bgr('#ffc070') if rng.random() < warm else bgr('#dfeaff')
        cv2.circle(out, (int(xs[i]), int(ys[i])), max(1, int(round(r))), (c * (.35 + .65 * rng.random())).tolist(), -1, cv2.LINE_AA)
    return out + soft(out, 3) * 1.2 + soft(out, 12) * 1.6

def exterior(name, im, sky, glass, horizon, city=None):
    """afternoon and night relighting of an exterior photograph"""
    x = f32(im); h, w = x.shape[:2]; L = lum(x); g = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
    t = np.clip(g / horizon, 0, 1)
    cloud = np.clip((L - .45) * 1.9, 0, 1); sky = sky[..., None]; glass = glass[..., None]
    # afternoon
    grad = bgr('#4d6a93') * (1 - t) + bgr('#ffc48c') * t
    s = grad * (.82 + .1 * L) + cloud * (bgr('#ffd9b4') * .42)
    land = (x * .72 + L * .28) * np.array([.66, .90, 1.13], np.float32)
    land = np.power(np.clip(land, 0, 1), 1.12) * 1.02
    haze = np.exp(-((g - horizon) / .11) ** 2) * (g > horizon - .02) * (.5 if horizon < 1 else 0) * (1 - soft(glass[..., 0] > .02, 3)[..., None])
    land = land * (1 - haze) + bgr('#f3b27c') * haze
    lit = rng.random((h // 6 + 1, w // 14 + 1)).astype(np.float32)
    lit = cv2.resize(lit, (w, h), interpolation=cv2.INTER_NEAREST)[..., None]
    gold = s * sky + land * (1 - sky)
    save(f'{name}-golden', gold * 255)
    # night
    grad = bgr('#050a18') * (1 - t) + bgr('#2b3a5e') * t
    s = grad + cloud * bgr('#26314d') * .4
    land = np.power(np.clip(L * .8 + x * .2, 0, 1), 1.5) * bgr('#5b77ad') * .34 + .006
    win = glass * (lit > .55) * (bgr('#ffa24d') * (.12 + 1.05 * (np.clip(lit - .55, 0, 1) / .45) ** 1.6))
    land = land + win + soft((win * 1.0), 9) * .9
    if city is not None: land = land + city
    night = s * sky + land * (1 - sky)
    if city is not None: night = night + soft(city, 20) * .5
    save(f'{name}-night', night * 255)

def interior(name, im, d, near, horizon, panes, lamps):
    """night relighting of a room: the view goes dark, the room is lit by its lamps"""
    x = f32(im); h, w = x.shape[:2]; L = lum(x)
    out = np.zeros((h, w), np.float32); cv2.fillPoly(out, [np.int32(q) for q in panes], 1.)
    out = soft(out * ss(near + .02, near, d), 1.0)[..., None]
    base = soft(L[..., 0], 60)[..., None]                       # flatten sun patches
    flat = x * np.clip((.50 / (base * .5 + L * .4 + .06)), .5, 1.2)
    glow = np.zeros((h, w, 1), np.float32)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32); yy /= h; xx /= w
    for lx, ly, r, p in lamps: glow[..., 0] += p * np.exp(-(((xx - lx) ** 2 + (yy - ly) ** 2) / (r * r)))
    room = flat * (.42 + glow * .95) * bgr('#ffddb8') * 1.2; room = ss(-.06, 1.12, room) * .55 + room * .45
    yy = yy[..., None]
    view = np.power(L, 1.6) * bgr('#6f8cc4') * .20 + bgr('#101a33') * .8
    built = (out[..., 0] > .9) & (np.arange(h)[:, None] > horizon) & ((x[..., 0] < x[..., 2] * 1.25) | (np.arange(h)[:, None] > horizon + 25))
    view = view + sprinkle((h, w), built, 260, 1, 3) * .8
    save(f'{name}-night', (room * (1 - out) + view * out) * 255)

def aerial():  # aerial (floor picker)
    a = load('aerial-site')
    a = lines(a, [[(440, 1122), (440, 1053), (455, 1030), (520, 990), (526, 950), (560, 893), (586, 882)], [(567, 890), (566, 308), (741, 303), (748, 890), (775, 890)],
                  [(742, 303), (748, 890)], [(775, 890), (771, 284), (935, 279), (960, 287), (944, 890), (985, 890), (1018, 945), (1030, 985), (1033, 1117), (440, 1122)]], 11)
    m = np.zeros(a.shape[:2], np.uint8); cv2.ellipse(m, (749, 205), (84, 112), 0, 0, 360, 255, -1); cv2.fillPoly(m, [np.int32([(690, 230), (815, 230), (764, 330), (742, 330)])], 255)
    m = soft(m / 255., 14); keep = np.ones_like(m); keep[299:, :742] = 0; keep[276:, 769:] = 0; keep[320:] = 0
    gap = np.zeros_like(m); gap[270:505, 744:770] = 1                    # sky seen between the towers
    m = np.maximum(m * soft(keep, 1), soft(gap, 1.5))[..., None]
    sky2 = cv2.warpAffine(a, np.float32([[1, 0, -255], [0, 1, 0]]), a.shape[1::-1], borderMode=cv2.BORDER_REFLECT)
    a = (a * (1 - m) + sky2 * m).astype(np.uint8)
    tower = np.zeros(a.shape[:2], np.float32)
    cv2.fillPoly(tower, [np.int32([(566, 306), (741, 301), (748, 915), (583, 915)]), np.int32([(771, 283), (958, 283), (945, 1100), (785, 1100)])], 1.)
    hsv = cv2.cvtColor(a, cv2.COLOR_BGR2HSV); Lu = lum(f32(a))[..., 0]
    sky = np.zeros(a.shape[:2], np.float32); sky[:506] = 1
    bl = np.zeros_like(sky); 
    for x0, x1, y0 in [(484, 570, 503), (380, 388, 492), (1056, 1120, 505)]: bl[y0:, x0:x1] = 1
    sky = soft(sky * (1 - tower) * (1 - bl), 1.2)
    glass = soft(tower * (Lu < .44), .7)
    glass *= (np.arange(a.shape[0])[:, None] > 300)
    built = np.zeros(a.shape[:2], bool); built[515:] = True
    exterior('aerial-site', a, sky, glass, 506 / 1440, sprinkle(a.shape[:2], built & (tower < .5) & (hsv[..., 1] < 150) & (Lu > .35), 1500, 1, 4))

def street():  # street level (arrival)
    t = load('towers-sky'); d = depth(t); hs = cv2.cvtColor(t, cv2.COLOR_BGR2HSV); Lu = lum(f32(t))[..., 0]
    sky = ss(.10, .04, d)
    sky = soft(cv2.morphologyEx(sky, cv2.MORPH_OPEN, np.ones((3, 3))), .8)
    bld = np.zeros(t.shape[:2], np.float32)
    cv2.fillPoly(bld, [np.int32([(566, 370), (760, 235), (925, 480), (945, 1140), (480, 1318)]), np.int32([(963, 560), (1190, 430), (1270, 640), (1370, 1318), (1010, 1190)])], 1.)
    green = (hs[..., 0] > 28) & (hs[..., 0] < 75) & (hs[..., 1] > 70)
    exterior('towers-sky', t, sky, soft(bld * (Lu < .42) * (sky < .3) * ~green, .7), 1.0)
    save('towers-sky-depth', d * 255, 70)

def rooms():  # rooms and amenities
    ROOMS = {  # nearest depth still outside the glass, horizon line, window panes, lamps (x, y, radius, power)
        'living': (.135, 400, [[(0, 28), (160, 72), (160, 493), (0, 512)], [(194, 82), (366, 130), (366, 486), (194, 486)], [(391, 145), (508, 180), (508, 478), (391, 482)],
                               [(750, 182), (892, 158), (892, 640), (750, 610)], [(908, 155), (1100, 120), (1100, 512), (908, 512)],
                               [(1119, 118), (1364, 85), (1364, 668), (1290, 668), (1290, 515), (1119, 512)]],
                   [(.62, .16, .30, .75), (.93, .45, .25, .55), (.25, .3, .28, .5), (.55, .62, .5, .4)]),
        'kitchen': (.075, 385, [[(980, 234), (1042, 208), (1042, 486), (980, 486)], [(1062, 200), (1165, 166), (1165, 500), (1062, 500)],
                                [(1190, 156), (1336, 112), (1336, 494), (1190, 494)], [(1364, 102), (1570, 35), (1570, 722), (1364, 660)]],
                    [(.33, .24, .24, .95), (.5, .1, .4, .5), (.1, .55, .4, .4), (.75, .45, .3, .45), (.4, .75, .4, .3)]),
        'living-1d': (1, 362, [[(20, 172), (130, 172), (130, 420), (20, 420)], [(502, 178), (612, 178), (612, 508), (502, 508)], [(623, 178), (734, 178), (734, 444), (623, 444)], [(746, 178), (856, 178), (856, 440), (746, 440)]],
                      [(.8, .25, .3, .7), (.2, .2, .3, .7), (.5, .75, .45, .5)])}
    for n in ['living', 'kitchen', 'living-1d', 'bedroom-night', 'bathroom', 'pool-night', 'gym', 'playroom', 'social', 'spa', 'pool-indoor', 'tower-entrance']:
        im = load(n); d = depth(im); save(n, im, 84); save(f'{n}-depth', cv2.GaussianBlur(cv2.resize(d, None, fx=.5, fy=.5, interpolation=cv2.INTER_AREA), (0, 0), 1.5) * 255, 75)
        if n in ROOMS: interior(n, im, d, *ROOMS[n])
    v = load('view-balcony'); d = depth(v); L = lum(f32(v))[..., 0]; yy = np.arange(v.shape[0])[:, None]
    sky = soft((yy < 662) * (d < .02 + .06 * (yy < 600)) * (L > .42) * 1., 1.2)
    save('view-balcony-depth', cv2.GaussianBlur(cv2.resize(d, None, fx=.5, fy=.5, interpolation=cv2.INTER_AREA), (0, 0), 1.5) * 255, 75)
    exterior('view-balcony', v, sky, np.zeros_like(L), 662 / 1280, sprinkle(L.shape, (yy > 668) & (L > .3), 420, 1, 3))

def podium():  # podium seen from above
    p = load('masterplan')
    p = clone(p, (128, 128, 368, 250), (-34, 122), 18)
    p = clone(p, (764, 636, 902, 794), (-122, 44), 22)
    p = clone(p, (976, 502, 1276, 628), (-120, 480), 20)
    p = lines(p, [[(1125, 612), (1125, 742)], [(1103, 714), (1125, 744), (1147, 714)]], 24, 7)
    save('masterplan', p, 86)
    x = f32(p); L = lum(x)
    pool = ss(.12, .3, x[..., 0] - x[..., 2])[..., None]
    pool = soft(pool[..., 0], 1.5)[..., None]
    yy, xx = np.mgrid[0:1600, 0:1600].astype(np.float32)
    deck = np.zeros((1600, 1600), np.float32)
    cv2.fillPoly(deck, [np.int32([(420, 330), (800, 330), (800, 690), (420, 690)]), np.int32([(955, 690), (1300, 690), (1300, 1075), (955, 1075)]), np.int32([(270, 640), (420, 720), (950, 790), (950, 935), (300, 920)])], 1.)
    deck = soft(deck, 22)[..., None]
    n = np.power(L, 1.3) * bgr('#5d78b4') * .30 + x * deck * bgr('#ffc88c') * .72 + pool * deck * x * np.array([.9, .75, .3], np.float32)
    save('masterplan-night', (n + soft(pool * deck * x, 25) * .35) * 255, 84)

def city():  # city
    c = load('aerial-city')
    for b, s in [((1150, 612, 1236, 758), (104, 0)), ((140, 112, 360, 256), (226, 0)), ((826, 552, 934, 668), (-118, 34)), ((812, 394, 1112, 512), (-330, -6)), ((930, 500, 996, 642), (76, 20)),
                 ((1094, 506, 1350, 624), (-20, 150)), ((474, 784, 764, 856), (-300, 40)), ((628, 842, 770, 968), (-150, 50))]:
        c = clone(c, b, s, 14)
    L = lum(f32(c))[..., 0]; sky = np.zeros(L.shape, np.float32); sky[:224] = 1
    built = np.zeros(L.shape, bool); built[232:] = True
    exterior('aerial-city', c, soft(sky, 1.5), np.zeros_like(L), 226 / 1600, sprinkle(L.shape, built & (L > .33), 2600, 1, 3))

def footage():  # footage
    def ff(*a): subprocess.run(['ffmpeg', '-v', 'error', '-y', *map(str, a)], check=True)
    X = ['-an', '-c:v', 'libx264', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']
    # drone climbing along the balconies: the 4 fps stills become fluid motion through optical flow
    dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
    fr = [cv2.resize(cv2.imread(str(SRC / f'seq/f{i:03d}.webp')), (720, 1280), interpolation=cv2.INTER_LANCZOS4) for i in range(57, 78)]
    enc = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', '720x1280', '-r', '30', '-i', '-', '-c:v', 'libx264', '-crf', '23',
                            '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(OUT / 'flight.mp4')], stdin=subprocess.PIPE)
    gy, gx = np.mgrid[0:1280, 0:720].astype(np.float32)
    grey = lambda im: cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
    warp = lambda im, fl, t: cv2.remap(im, gx - fl[..., 0] * t, gy - fl[..., 1] * t, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    for a, b in zip(fr, fr[1:]):
        ab, ba = (cv2.GaussianBlur(dis.calc(grey(p), grey(q), None), (0, 0), 6) for p, q in ((a, b), (b, a)))
        for k in range(4):
            t = k / 4
            enc.stdin.write((warp(a, ab, t) * (1 - t) + warp(b, ba, 1 - t) * t).astype(np.uint8).tobytes())
    enc.stdin.close(); enc.wait()

    jobs = [
        lambda: ff('-ss', 2.0, '-t', 7.3, '-i', SRC / 'walkthrough.mp4', *X, '-crf', 25, OUT / 'walkthrough.mp4'),
        lambda: ff('-ss', 2.3, '-i', SRC / 'walkthrough.mp4', '-frames:v', 1, OUT / 'walkthrough.webp'),
    ]
    with ThreadPoolExecutor(3) as e: list(e.map(lambda j: j(), jobs))

for fn in (aerial, street, rooms, podium, city, footage):
    if PART in ('all', fn.__name__): fn()
