"""Dev tool: renders the generated circuit layouts with the same Catmull-Rom
sampling the game uses, so shapes and kinks can be checked by eye."""
import json, math
from PIL import Image, ImageDraw, ImageFont

specs = json.load(open('tmp/track-preview.json'))
W, H = 460, 360
cols = 3
rows = math.ceil(len(specs) / cols)
img = Image.new('RGB', (W * cols, H * rows), '#0b0d11')
d = ImageDraw.Draw(img)
try:
    font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 17)
    mono = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf', 12)
except Exception:
    font = mono = ImageFont.load_default()

def catmull_closed(pts, steps=24):
    n = len(pts)
    out = []
    for i in range(n):
        p0, p1, p2, p3 = pts[(i - 1) % n], pts[i], pts[(i + 1) % n], pts[(i + 2) % n]
        for k in range(steps):
            t = k / steps
            t2, t3 = t * t, t * t * t
            def c(a, b, c_, dd):
                return 0.5 * ((2 * b) + (-a + c_) * t + (2 * a - 5 * b + 4 * c_ - dd) * t2 + (-a + 3 * b - 3 * c_ + dd) * t3)
            out.append((c(p0[0], p1[0], p2[0], p3[0]), c(p0[1], p1[1], p2[1], p3[1])))
    return out

for i, s in enumerate(specs):
    pts = s['points']
    curve = catmull_closed(pts)
    xs = [p[0] for p in curve]; zs = [p[1] for p in curve]
    minx, maxx, minz, maxz = min(xs), max(xs), min(zs), max(zs)
    pad = 40
    scale = min((W - pad * 2) / (maxx - minx), (H - pad * 3) / (maxz - minz))
    ox = (i % cols) * W + (W - (maxx - minx) * scale) / 2
    oy = (i // cols) * H + pad + 22 + (H - pad * 3 - 22 - (maxz - minz) * scale) / 2
    xy = [(ox + (x - minx) * scale, oy + (z - minz) * scale) for x, z in curve]
    # length
    L = sum(math.dist(xy[k], xy[(k + 1) % len(xy)]) for k in range(len(xy)))
    d.polygon(xy, outline=None, fill='#141a22')
    d.line(xy + [xy[0]], fill='#ff4a1c', width=7, joint='curve')
    d.line(xy + [xy[0]], fill='#0b0d11', width=1, joint='curve')
    # control points + start marker
    for x, z in pts:
        cx, cy = ox + (x - minx) * scale, oy + (z - minz) * scale
        d.ellipse([cx - 2, cy - 2, cx + 2, cy + 2], fill='#38d6e6')
    d.rectangle([(i % cols) * W + 1, (i // cols) * H + 1, (i % cols) * W + W - 2, (i // cols) * H + H - 2], outline='#1d2530')
    d.text(((i % cols) * W + 16, (i // cols) * H + 16), s['name'], fill='#e8eaee', font=font)
    meta = f"{s['city']} · {s['lengthM']/1000:.2f} km · {s['corners']} corners · Rmin {s['minRadiusM']:.0f}m"
    d.text(((i % cols) * W + 16, (i // cols) * H + 40), meta, fill='#8b93a1', font=mono)

img.save('tmp/tracks-preview.png')
print('tmp/tracks-preview.png')
