"""Bohratoons edit template for Reels Factory: bohra.py edit '<json plan>'. Prints "@ ..." progress and, last, "@@JSON {...}".

A port of the series' own edit (bohratoons/episodes/s2e14/edit14_build.py) to this box's libraries (numpy, scipy, Pillow;
no OpenCV): every shot stretched to its place on the beat grid, the approved screens keyed onto the lit devices (key modes
pale, cyan, cool, teal; a laptop seen edge-on ordered by its short sides; missed laptop frames bridged by the corners of the
nearest keyed ones), the pop-up cards sliding in bottom-left, the count-up counter, the boxed hook for the first seconds, the
details card low and never over a face, the end pill, and the Hinglish captions 2 to 3 words at a time. The renders' own
audio is never used here: the picture only. QC: a contact sheet and a blank-screen sheet of every shot.
"""
import json, os, subprocess, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from scipy import ndimage as nd
from scipy.spatial import ConvexHull

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import reels as R  # noqa: E402  homography, warp, hull_quad, min_rect (the series' screen method)

W, HH = R.W, R.H


def say(s):
    print("@", s, flush=True)


def done(o):
    print("@@JSON " + json.dumps(o), flush=True)


# ---------- keying ----------
def hsv(r):
    a = np.asarray(Image.fromarray(r).convert("HSV")).astype(np.int32)
    return a[..., 0] * 180 // 255, a[..., 1], a[..., 2]  # hue in OpenCV's 0..180, as the series' thresholds are written


def key_mask(r, mode):
    h, s, v = hsv(r)
    blue = (h > 85) & (h < 115) & (v > 150)
    if mode == "cyan":
        return blue & (s > 12)
    if mode == "cool":  # bluish-white only: blue above red, so cream walls, cushions and kurtas stay out
        return (v > 175) & (r[..., 2].astype(int) - r[..., 0].astype(int) >= 6)
    if mode == "teal":  # the green-blue phone UI the video model draws
        return (h > 70) & (h < 115) & (v > 120) & (s > 40)
    return blue | ((v > 170) & (s < 115))  # pale: near-white or pale blue


def strip_order(q):
    """A screen seen nearly edge-on: its two SHORT sides are top and bottom. Returns [tl, tr, br, bl], never mirrored."""
    e = [np.linalg.norm(q[i] - q[(i + 1) % 4]) for i in range(4)]
    a, b = (0, 2) if e[0] + e[2] < e[1] + e[3] else (1, 3)
    top = min((a, b), key=lambda i: (q[i][1] + q[(i + 1) % 4][1]) / 2)
    o = np.float32([q[(top + k) % 4] for k in range(4)])
    area = sum(o[k][0] * o[(k + 1) % 4][1] - o[(k + 1) % 4][0] * o[k][1] for k in range(4))
    return np.float32([o[1], o[0], o[3], o[2]]) if area < 0 else o


def upright(box):
    box = box[np.argsort(box[:, 1])]
    top, bot = box[:2], box[2:]
    tl, tr = top[np.argsort(top[:, 0])]
    bl, br = bot[np.argsort(bot[:, 0])]
    return np.float32([tl, tr, br, bl])


def find_screen(f, k):
    """The lit screen in the key's region: (quad in frame coordinates, mask) or (None, None)."""
    x0, y0, x1, y1 = k["roi"]
    r = f[y0:y1, x0:x1]
    m = key_mask(r, k.get("mode", "pale"))
    m = nd.binary_closing(m, np.ones((9, 9)))
    m = nd.binary_opening(m, np.ones((5, 5)))
    lab, n = nd.label(m)
    if not n:
        return None, None
    areas = np.bincount(lab.ravel())
    best = None
    for j in np.argsort(-areas[1:])[:6] + 1:
        a = areas[j]
        if a < k.get("amin", 600) or a > 450000:
            continue
        pts = np.argwhere(lab == j)[:, ::-1].astype(np.float64)
        try:
            hull = pts[ConvexHull(pts).vertices]
        except Exception:
            continue
        if a / max(R.poly_area(hull), 1) < k.get("smin", 0.6):
            continue
        rect, _ = R.min_rect(hull)
        rw, rh = np.linalg.norm(rect[1] - rect[0]), np.linalg.norm(rect[2] - rect[1])
        if min(rw, rh) < 4 or not (k.get("armin", 1.0) < max(rw, rh) / min(rw, rh) < k.get("armax", 9.0)):
            continue
        best = (j, hull, rect)
        break
    if best is None:
        return None, None
    j, hull, rect = best
    q = R.hull_quad(hull)
    q = (q if q is not None else rect) + np.array([x0, y0])
    q = strip_order(np.float32(q)) if k.get("strip") else upright(np.float32(q))
    mask = np.zeros((HH, W), bool)
    mask[y0:y1, x0:x1] = lab == j
    return q, mask


def warp_in(f, design, q, mask=None):
    w = R.warp(design, q)
    if mask is None:
        mask = R.quad_mask(q)
    a = nd.gaussian_filter(nd.binary_dilation(mask, np.ones((5, 5))).astype(np.float32), 1.2)[..., None]
    out = f.astype(np.float32)
    return (out * (1 - a) + (w * 0.93 + out * 0.07) * a).astype(np.uint8)


def bridge(qs, k, lim):
    a = next((i for i in range(k - 1, max(-1, k - lim - 1), -1) if qs[i] is not None), None)
    b = next((i for i in range(k + 1, min(len(qs), k + lim + 1)) if qs[i] is not None), None)
    if a is None and b is None:
        return None
    if a is None or b is None:
        return qs[a if b is None else b]
    t = (k - a) / (b - a)
    return (qs[a] * (1 - t) + qs[b] * t).astype(np.float32)


# ---------- graphics ----------
FONTS = {}


def font(path, size):
    if (path, size) not in FONTS:
        try:
            FONTS[(path, size)] = ImageFont.truetype(path, size)
        except Exception:
            FONTS[(path, size)] = ImageFont.load_default()
    return FONTS[(path, size)]


def boxed(lines, size, fp, yellow=(255, 214, 20)):
    im = Image.new("RGBA", (W, 60 + len(lines) * (size + 60)), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    y = 10
    for i, t in enumerate(lines):
        f = font(fp, size)
        l, tp, r, b = d.textbbox((0, 0), t, font=f)
        w, h = r - l, b - tp
        bg, fg = ((20, 20, 20, 235), (255, 255, 255)) if i == 0 else (yellow + (245,), (15, 15, 15))
        x = (W - w) // 2
        d.rounded_rectangle((x - 24, y, x + w + 24, y + h + 32), 14, fill=bg)
        d.text((x - l, y + 16 - tp), t, font=f, fill=fg)
        y += h + 42
    return im.crop((0, 0, W, y + 8))


def counter(k, c, fp):
    """'<N> orders' over a yellow '✓ k/<N> sorted' (the tick is drawn: it is in no caption font)."""
    t2 = "     %d/%d %s" % (k, c["n"], c.get("doneWord", "sorted"))
    im = boxed(["%d %s" % (c["n"], c.get("word", "orders")), t2], 56, fp)
    d = ImageDraw.Draw(im)
    f = font(fp, 56)
    l, tp, r, b = d.textbbox((0, 0), t2, font=f)
    x = (W - (r - l)) // 2 + 10
    ys = [y for y in range(im.height) if im.getpixel((W // 2, y))[:3] == (255, 214, 20)]
    cy = (ys[0] + ys[-1]) // 2 if ys else im.height - 50
    d.line([(x, cy), (x + 12, cy + 14), (x + 38, cy - 16)], fill=(0, 128, 105), width=9, joint="curve")
    return im


def pill(text, fp, size=52):
    im = Image.new("RGBA", (W, 120), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    f = font(fp, size)
    l, tp, r, b = d.textbbox((0, 0), text, font=f)
    w = r - l
    x = (W - w) // 2
    d.rounded_rectangle((x - 32, 8, x + w + 32, 100), 46, fill=(20, 20, 24, 230))
    d.text((x - l, 54 - (b - tp) / 2 - tp), text, font=f, fill=(255, 255, 255))
    return im


def caption(text, fp, size):
    f = font(fp, size)
    im = Image.new("RGBA", (W, size + 64), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    l, tp, r, b = d.textbbox((0, 0), text, font=f, stroke_width=7)
    d.text(((W - (r - l)) // 2 - l, 18), text, font=f, fill=(255, 255, 255), stroke_width=7, stroke_fill=(15, 15, 15))
    return im


def popup(png, width):
    s = Image.open(png).convert("RGB")
    h = int(width * s.height / s.width)
    s = s.resize((width, h), Image.LANCZOS)
    pad = 12
    fr = Image.new("RGBA", (width + 2 * pad, h + 2 * pad), (0, 0, 0, 0))
    ImageDraw.Draw(fr).rounded_rectangle((0, 0, fr.width - 1, fr.height - 1), 36, fill=(18, 18, 20, 255))
    m = Image.new("L", s.size, 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, width - 1, h - 1), 28, fill=255)
    fr.paste(s, (pad, pad), m)
    sh = Image.new("RGBA", (fr.width + 60, fr.height + 60), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle((30, 40, fr.width + 30, fr.height + 40), 30, fill=(0, 0, 0, 110))
    sh = sh.filter(ImageFilter.GaussianBlur(16))
    sh.alpha_composite(fr, (30, 30))
    return sh


def paste(frame, layer, x, y, alpha=1.0):
    if alpha <= 0:
        return frame
    im = Image.fromarray(frame).convert("RGBA")
    if alpha < 1:
        layer = layer.copy()
        layer.putalpha(layer.getchannel("A").point(lambda v: int(v * alpha)))
    im.alpha_composite(layer, (int(x), int(y)))
    return np.array(im.convert("RGB"))


ease = lambda x: 1 - (1 - min(1, max(0, x))) ** 3


def read_shot(s, fps):
    n = round((s["start"] + s["dur"]) * fps) - round(s["start"] * fps)
    f = max(0.05, s["dur"] / max(0.05, s["b"] - s["a"]))
    vf = "setpts=%.5f*(PTS-STARTPTS),fps=%d,scale=%d:%d:flags=lanczos,setsar=1,tpad=stop_mode=clone:stop_duration=0.6" % (f, fps, W, HH)
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", "%.3f" % s["a"], "-t", "%.3f" % (s["b"] - s["a"]), "-i", s["src"], "-an", "-vf", vf, "-frames:v", str(n), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True).stdout
    fr = np.frombuffer(raw, np.uint8)
    fr = fr[: len(fr) // (W * HH * 3) * (W * HH * 3)].reshape(-1, HH, W, 3)
    if not len(fr):
        fr = np.zeros((1, HH, W, 3), np.uint8)
    if len(fr) < n:
        fr = np.concatenate([fr, np.repeat(fr[-1:], n - len(fr), 0)])
    return fr[:n]


def edit(a):
    fps, total = a.get("fps", 24), a["total"]
    fp, cs, cy = a["font"], a.get("captionSize", 66), a.get("captionY", 1130)
    G = {"hook": boxed(a["hook"]["lines"], 58, fp) if a.get("hook") else None, "end": pill(a["end"]["text"], fp) if a.get("end") else None,
         "det": Image.open(a["details"]["png"]).convert("RGBA").resize(tuple(a["details"].get("size", [882, 540])), Image.LANCZOS) if a.get("details") else None,
         "pop": [(p, popup(p["png"], p.get("width", 300))) for p in a.get("popups", [])]}
    des = {}
    cnt, capimg = {}, {}
    os.makedirs(os.path.dirname(a["out"]), exist_ok=True)
    enc = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "%dx%d" % (W, HH), "-r", str(fps), "-i", "-",
                            "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", a["out"]], stdin=subprocess.PIPE)
    qc, blank, misses = [], [], {}
    for si, s in enumerate(a["shots"]):
        say("shot %d of %d" % (si + 1, len(a["shots"])))
        frames = read_shot(s, fps)
        t0 = round(s["start"] * fps) / fps
        quads = {}
        for ki, k in enumerate(s.get("keys", [])):
            if k["png"] not in des:
                des[k["png"]] = Image.open(k["png"]).convert("RGB")
            quads[ki] = [find_screen(frames[j], k) for j in range(len(frames))]
        for j in range(len(frames)):
            t = t0 + j / fps
            f = frames[j].copy()
            for ki, k in enumerate(s.get("keys", [])):
                q, m = quads[ki][j]
                if q is None and k.get("fill"):
                    q = bridge([x[0] for x in quads[ki]], j, k["fill"])
                    m = None
                if q is None:
                    misses[str(si + 1)] = misses.get(str(si + 1), 0) + 1
                    continue
                f = warp_in(f, des[k["png"]], q, m)
            d = a.get("details")
            if d and d["a"] < t < d["b"]:
                e = ease((t - d["a"]) / 0.25)
                f = paste(f, G["det"], (W - G["det"].width) // 2, d.get("y", 1290) + (1 - e) * 200, e)
            for p, im in G["pop"]:
                if p["a"] < t < p["b"]:
                    e, out = ease((t - p["a"]) / 0.25), min(1, max(0, (p["b"] - t) / 0.2))
                    f = paste(f, im, p.get("x", -12), 1900 - im.height + (1 - e) * 500 + (1 - out) * 500)
            c = a.get("counter")
            if c and c["a"] <= t < c["b"]:
                kk = int(min(c["n"], max(0, (t - c["a"]) / c.get("countSeconds", 1.0) * c["n"])))
                if kk not in cnt:
                    cnt[kk] = counter(kk, c, fp)
                f = paste(f, cnt[kk], 0, c.get("y", 150))
            h = a.get("hook")
            if h and t < h["until"]:
                f = paste(f, G["hook"], 0, h.get("y", 140), 1.0 if t < h["until"] - 0.2 else (h["until"] - t) / 0.2)
            en = a.get("end")
            if en and t > en["from"]:
                f = paste(f, G["end"], 0, en.get("y", 1650), min(1, (t - en["from"]) / 0.25))
            for x0, x1, text in a.get("captions", []):
                if x0 <= t < x1:
                    if text not in capimg:
                        capimg[text] = caption(text, fp, cs)
                    f = paste(f, capimg[text], 0, cy)
                    break
            enc.stdin.write(f.tobytes())
            if j in (2, len(frames) // 2, len(frames) - 3):
                blank.append(Image.fromarray(f).resize((180, 320)))
            if j == len(frames) // 2:
                qc.append(Image.fromarray(f).resize((216, 384)))
    enc.stdin.close()
    enc.wait()
    sheet = Image.new("RGB", (216 * 5, 384 * ((len(qc) + 4) // 5)), "white")
    for i, im in enumerate(qc):
        sheet.paste(im, ((i % 5) * 216, (i // 5) * 384))
    sheet.save(a["sheet"], quality=85)
    bs = Image.new("RGB", (180 * 6, 320 * ((len(blank) + 5) // 6)), "white")
    for i, im in enumerate(blank):
        bs.paste(im, ((i % 6) * 180, (i // 6) * 320))
    bs.save(a["blank"], quality=85)
    done({"misses": misses, "frames": int(round(total * fps))})


if __name__ == "__main__":
    {"edit": edit}[sys.argv[1]](json.loads(sys.argv[2]))
