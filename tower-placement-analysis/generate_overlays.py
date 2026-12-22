import json, re
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(__file__).resolve().parent
MAPS = ROOT / "assets" / "stage-maps-v3"

raw = (ROOT / "stage-maps-v3.js").read_text()
layouts = json.loads(re.search(r"window\.STAGE_MAP_LAYOUTS_V3\s*=\s*(\[.*\]);", raw, re.S).group(1))
game = (ROOT / "game.js").read_text()
blocker_text = re.search(r"const STAGE_BACKGROUND_BLOCKERS = \{(.*?)\n\};", game, re.S).group(1)
blockers = {}
for stage in range(1,16):
    values = re.search(rf"\n  {stage}: \[(.*?)\n  \]", blocker_text, re.S).group(1)
    blockers[stage] = [list(map(int, item.split(','))) for item in re.findall(r"\[([^\]]+)\]", values)]

def hsv(rgb):
    a = rgb.astype(np.float32) / 255
    mx, mn = a.max(2), a.min(2)
    d = mx - mn
    h = np.zeros_like(mx)
    nz = d > 1e-5
    r, g, b = a[...,0], a[...,1], a[...,2]
    q = nz & (mx == r); h[q] = ((g[q]-b[q])/d[q]) % 6
    q = nz & (mx == g); h[q] = (b[q]-r[q])/d[q] + 2
    q = nz & (mx == b); h[q] = (r[q]-g[q])/d[q] + 4
    h *= 60
    s = np.where(mx > 0, d / np.maximum(mx, 1e-5), 0)
    return h, s, mx

def roads(stage):
    mask = Image.new("L", (1000,650), 0)
    d = ImageDraw.Draw(mask)
    for points in layouts[stage-1]:
        d.line([tuple(p) for p in points], fill=255, width=64, joint="curve")
    return mask

def obstacle_seed(stage, rgb, road):
    h,s,v = hsv(rgb)
    r,g,b = [rgb[...,i].astype(np.int16) for i in range(3)]
    notroad = np.asarray(road) < 128
    biome = (stage-1)//3
    seed = np.zeros(v.shape, bool)
    if biome == 2: # definite standing water between swamp paths
        seed |= ((h > 155) & (h < 215) & (s > .28) & (v < .40))
    elif biome == 3: # definite blue ice pools/crystals and dark rock/tree masses
        seed |= ((h > 188) & (h < 222) & (s > .58) & (v < .72))
        seed |= v < .28
    elif biome == 4: # definite glowing lava
        seed |= (r > 180) & (g > 42) & (b < 82) & (r > g*1.55)
    return seed & notroad

def cleaned_obstacles(seed):
    # Smooth semantic terrain masks without spreading them over nearby ground.
    im = Image.fromarray((seed*255).astype('uint8'))
    im = im.filter(ImageFilter.MedianFilter(5))
    im = im.filter(ImageFilter.MaxFilter(3))
    return im

def overlay(stage):
    source = Image.open(MAPS / f"stage-{stage:02}.webp").convert("RGB").resize((1000,650), Image.Resampling.LANCZOS)
    rgb = np.asarray(source)
    road = roads(stage)
    obs = cleaned_obstacles(obstacle_seed(stage, rgb, road))
    # Curated obstacle footprints: major trees, rocks, bushes, ruins, crystals,
    # dead growth and other clearly solid map features. Values include tower-base clearance.
    obs_draw = ImageDraw.Draw(obs)
    for x,y,rx,ry in blockers[stage]:
        obs_draw.ellipse((x-rx,y-ry,x+rx,y+ry), fill=255)
    blocked = Image.fromarray(np.maximum(np.asarray(road), np.asarray(obs)).astype('uint8'))
    red = Image.new("RGBA", source.size, (238,38,48,148))
    out = source.convert("RGBA")
    out.alpha_composite(Image.composite(red, Image.new("RGBA", source.size, (0,0,0,0)), blocked))
    d = ImageDraw.Draw(out)
    d.rounded_rectangle((16,16,218,58), 9, fill=(10,16,20,225), outline=(255,255,255,65), width=1)
    d.text((30,27), f"STAGE {stage} - BLOCKED", fill=(255,255,255,255), font=ImageFont.load_default(size=18))
    out.convert("RGB").save(OUT / f"stage-{stage:02}-blocked.jpg", quality=93)
    return out.convert("RGB")

thumbs=[]
for stage in range(1,16):
    thumbs.append(overlay(stage).resize((500,325), Image.Resampling.LANCZOS))

sheet = Image.new("RGB", (1500,1625), (12,18,22))
for i, im in enumerate(thumbs): sheet.paste(im, ((i%3)*500,(i//3)*325))
sheet.save(OUT / "all-stages-blocked.jpg", quality=92)
