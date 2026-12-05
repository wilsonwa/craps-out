# Draws the iPhone app icon and launch image into resources/.
# The icon is the same two dice as icons/icon.svg, drawn full-bleed at
# 1024 x 1024 with no transparency (iOS rounds the corners itself).
# Run from the repo root:  python scripts/make-icons.py   (needs Pillow)
from PIL import Image, ImageDraw, ImageFilter

S = 1024
K = S / 192  # the SVG is drawn on a 192 grid

BG = (26, 26, 46)          # #1a1a2e
FACE = (245, 240, 224)     # #f5f0e0
EDGE = (212, 168, 67)      # #d4a843
PIP = (26, 26, 46)


def die(pips, cx, cy, angle):
    """One die as an RGBA layer the size of the icon, with its shadow."""
    big = 4  # draw large and scale down for smooth edges
    n = int(74 * K * big) + 40 * big
    tile = Image.new('RGBA', (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(tile)
    h = 37 * K * big
    c = n / 2
    d.rounded_rectangle([c - h, c - h, c + h, c + h], radius=11 * K * big,
                        fill=FACE, outline=EDGE, width=int(3.5 * K * big))
    r = 7 * K * big
    for px, py in pips:
        x, y = c + px * K * big, c + py * K * big
        d.ellipse([x - r, y - r, x + r, y + r], fill=PIP)
    tile = tile.rotate(-angle, resample=Image.BICUBIC, expand=True)
    tile = tile.resize((tile.width // big, tile.height // big), Image.LANCZOS)

    layer = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ox, oy = int(cx * K - tile.width / 2), int(cy * K - tile.height / 2)
    # drop shadow: the die's outline, darkened, offset and blurred
    alpha = tile.split()[3]
    shadow = Image.new('RGBA', tile.size, (0, 0, 0, 140))
    shadow.putalpha(alpha.point(lambda a: a * 140 // 255))
    sl = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    sl.paste(shadow, (ox + int(2 * K), oy + int(3 * K)), shadow)
    sl = sl.filter(ImageFilter.GaussianBlur(3 * K))
    layer = Image.alpha_composite(layer, sl)
    top = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    top.paste(tile, (ox, oy), tile)
    return Image.alpha_composite(layer, top)


icon = Image.new('RGBA', (S, S), BG + (255,))
icon = Image.alpha_composite(icon, die([(17, -17), (-17, 17)], 62, 100, -14))
icon = Image.alpha_composite(icon, die([(-17, -17), (17, -17), (0, 0), (-17, 17), (17, 17)], 126, 92, 11))
icon.convert('RGB').save('resources/icon-1024.png', optimize=True)

# launch screen: the app's own background colour, nothing else
Image.new('RGB', (2732, 2732), (13, 9, 6)).save('resources/splash-2732.png', optimize=True)
print('wrote resources/icon-1024.png and resources/splash-2732.png')
