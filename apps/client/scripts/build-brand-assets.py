#!/usr/bin/env python3
"""Regenerate every Library logo and app icon from the geometry below.

Run from anywhere; needs Pillow and apps/client's node_modules:

    uv run --with pillow apps/client/scripts/build-brand-assets.py

SVGs are written from this file, rasterised by `tauri icon`, and pasted next to
the existing wordmark lettering, which stays a bitmap.
"""

import io
import math
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path

from PIL import Image

CLIENT = Path(__file__).resolve().parents[1]
ROOT = CLIENT.parents[1]
LOGO = CLIENT / 'src/assets/brand/library-logo'
ICONS = CLIENT / 'src-tauri/icons'
WEB = ROOT / 'apps/web/public'
PLUGIN = ROOT / 'plugins/library/assets'

NAVY, BLUE, REVERSE, WHITE = '#07172f', '#1557ff', '#4d7cff', '#ffffff'
TILT = math.radians(30)

# Planet radius, orbit width, node radius, gap around the orbit, orbit radius.
REGULAR = (340, 60, 84, 34, 600)
# Below 32px the gap and the orbit would blur away, so both are heavier.
COMPACT = (336, 88, 108, 46, 640)


def mark(planet, orbit, shape=REGULAR, scale=1.0):
    """The planet with the orbit cut out of it, so any background shows through."""
    r, width, node, gap, curve = shape
    x, y = r * math.cos(TILT), r * math.sin(TILT)
    ends = ((512 - x, 512 + y), (512 + x, 512 - y))
    path = f'M{ends[0][0]:.1f} {ends[0][1]:.1f}A{curve} {curve} 0 0 0 {ends[1][0]:.1f} {ends[1][1]:.1f}'

    def orbit_shape(color, grow, indent):
        lines = [f'<path d="{path}" fill="none" stroke="{color}" stroke-width="{width + 2 * grow}"/>']
        lines += [f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{node + grow}" fill="{color}"/>' for cx, cy in ends]
        return [' ' * indent + line for line in lines]

    out = [
        '  <mask id="gap" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024">',
        '    <rect width="1024" height="1024" fill="#fff"/>',
        *orbit_shape('#000', gap, 4),
        '  </mask>',
        f'  <circle cx="512" cy="512" r="{r}" fill="{planet}" mask="url(#gap)"/>',
        *orbit_shape(orbit, 0, 2),
    ]
    if scale != 1.0:
        out = [f'  <g transform="translate(512 512) scale({scale}) translate(-512 -512)">', *out, '  </g>']
    return '\n'.join(out)


def svg(title, *body):
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" role="img" aria-labelledby="title">\n'
        f'  <title id="title">{title}</title>\n' + '\n'.join(body) + '\n</svg>\n'
    )


def canvas(color):
    return f'  <rect width="1024" height="1024" fill="{color}"/>'


def plate(color, size, radius):
    inset = (1024 - size) / 2
    return f'  <rect x="{inset:g}" y="{inset:g}" width="{size}" height="{size}" rx="{radius}" fill="{color}"/>'


# name: (svg, exported PNG sizes)
VARIANTS = {
    'master': (svg('Library logo', mark(NAVY, BLUE)), (16, 32, 64, 128, 256, 512, 1024)),
    'primary-white': (svg('Library logo on white', canvas(WHITE), mark(NAVY, BLUE)), (512, 1024)),
    'app-icon': (svg('Library compact logo', mark(NAVY, BLUE, COMPACT)), (16, 32, 64, 128, 256, 512, 1024)),
    'app-icon-dark': (svg('Library compact logo for dark backgrounds', mark(WHITE, REVERSE, COMPACT)), ()),
    'monochrome': (svg('Library monochrome logo', mark(NAVY, NAVY)), (1024,)),
    'monochrome-black': (svg('Library black logo', canvas(WHITE), mark('#000000', '#000000')), (512, 1024)),
    'monochrome-blue': (svg('Library blue logo', canvas(WHITE), mark(BLUE, BLUE)), (512, 1024)),
    'knockout-white': (svg('Library white logo', canvas(NAVY), mark(WHITE, WHITE)), (512, 1024)),
    'grayscale': (svg('Library grayscale logo', canvas(WHITE), mark('#111827', '#6b7280')), (512, 1024)),
    'reverse': (svg('Library reversed logo', canvas(NAVY), mark(WHITE, REVERSE)), (512, 1024)),
    'badge-dark': (svg('Library dark badge', plate(NAVY, 928, 209), mark(WHITE, REVERSE, scale=0.94)), (512, 1024)),
    'badge-light': (svg('Library light badge', plate('#f3f6fb', 928, 209), mark(NAVY, BLUE, scale=0.94)), (512, 1024)),
}

ICON_SOURCES = {
    # macOS expects the artwork in an 824 square centred on 1024.
    'icon-source.svg': svg('Library app icon', plate(NAVY, 824, 186), mark(WHITE, REVERSE, scale=0.835)),
    'icon-source-small.svg': svg('Library small app icon', plate(NAVY, 824, 186), mark(WHITE, REVERSE, COMPACT, 0.835)),
    'icon-source-android-bg.svg': svg('Library adaptive icon background', canvas(NAVY)),
    # An adaptive layer only guarantees the middle 61% (66 of 108dp). Scaled here
    # because the CLI does not apply the manifest's `android_fg_scale`.
    'icon-source-android-fg.svg': svg('Library adaptive icon foreground', mark(WHITE, REVERSE, scale=0.73)),
    # Android tints this one, so it is a single opaque colour with real holes.
    'icon-source-android-monochrome.svg': svg('Library themed icon glyph', mark(WHITE, WHITE, scale=0.73)),
}


def tauri_icon(*args):
    subprocess.run(['node', 'node_modules/@tauri-apps/cli/tauri.js', 'icon', *map(str, args)],
                   cwd=CLIENT, check=True, stdout=subprocess.DEVNULL)


def render(source, *sizes):
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / 'source.svg'
        path.write_text(source)
        tauri_icon(path, '-o', tmp, *(arg for size in sizes for arg in ('-p', size)))
        return [Image.open(Path(tmp) / f'{size}x{size}.png').convert('RGBA') for size in sizes]


def write_ico(path, images):
    blobs = []
    for image in images:
        buffer = io.BytesIO()
        image.save(buffer, 'PNG', optimize=True)
        blobs.append(buffer.getvalue())
    offset = 6 + 16 * len(images)
    head = struct.pack('<HHH', 0, 1, len(images))
    for image, blob in zip(images, blobs):
        side = image.width % 256
        head += struct.pack('<BBBBHHII', side, side, 0, 0, 1, 32, len(blob), offset)
        offset += len(blob)
    path.write_bytes(head + b''.join(blobs))


def replace_mark(path, box, background, planet, orbit):
    """Swap the mark inside `box`, leaving the lettering outside it untouched."""
    image = Image.open(path)
    mode = image.mode
    image = image.convert('RGBA')
    image.paste(background, box)
    left, top, right, bottom = box
    # The mark spans 848 of its 1024 canvas (planet diameter 680 high).
    size = round(min((right - left) / 848, (bottom - top) / 680) * 1024)
    art = render(svg('mark', mark(planet, orbit)), size)[0]
    layer = Image.new('RGBA', image.size)
    layer.paste(art, ((left + right - size) // 2, (top + bottom - size) // 2))
    Image.alpha_composite(image, layer).convert(mode).save(path, optimize=True)


def build_logo():
    for name, (source, sizes) in VARIANTS.items():
        (LOGO / f'{name}.svg').write_text(source)
        if sizes:
            for size, image in zip(sizes, render(source, *sizes)):
                image.save(LOGO / 'png' / f'{name}-{size}.png', optimize=True)
    shutil.copy(LOGO / 'app-icon.svg', PLUGIN / 'icon.svg')
    shutil.copy(LOGO / 'master.svg', PLUGIN / 'logo.svg')


def build_app_icons():
    for name, source in ICON_SOURCES.items():
        (ICONS / name).write_text(source)
    tauri_icon(ICONS / 'icon-manifest.json')

    small = {im.width: im for im in render(ICON_SOURCES['icon-source-small.svg'], 16, 24, 32)}
    large = render(ICON_SOURCES['icon-source.svg'], 48, 64, 256)
    small[32].save(ICONS / '32x32.png', optimize=True)
    # Tauri wants the 32px layer first; Pillow would sort the layers by size.
    write_ico(ICONS / 'icon.ico', [small[32], small[16], small[24], *large])

    # The App Store rejects icons with an alpha channel.
    for path in (ICONS / 'ios').glob('*.png'):
        image = Image.open(path).convert('RGBA')
        flat = Image.new('RGBA', image.size, NAVY)
        Image.alpha_composite(flat, image).convert('RGB').save(path, optimize=True)
    shutil.copy(ICONS / 'ios/AppIcon-512@2x.png',
                ROOT / 'apps/ios/Library/Assets.xcassets/AppIcon.appiconset/AppIcon.png')


def build_web():
    light = VARIANTS['app-icon'][0]
    dark = VARIANTS['app-icon-dark'][0]
    # iOS paints transparency black, which would swallow the navy planet.
    touch = render(svg('Library', canvas(NAVY), mark(WHITE, REVERSE, scale=0.94)), 180)[0].convert('RGB')
    favicon = render(light, 16, 32, 48, 64)
    for public in (WEB, CLIENT / 'public'):
        (public / 'favicon.svg').write_text(light)
        favicon[-1].save(public / 'favicon-light.png', optimize=True)
        render(dark, 64)[0].save(public / 'favicon-dark.png', optimize=True)
        favicon[-1].save(public / 'favicon.ico', sizes=[im.size for im in favicon], append_images=favicon[:-1])
        touch.save(public / 'apple-touch-icon.png', optimize=True)

    brand = WEB / 'brand'
    clear, black, paper = (0, 0, 0, 0), (0, 0, 0, 255), (247, 250, 255, 255)
    on_light, on_dark = (NAVY, BLUE), (WHITE, REVERSE)
    for name, box, background, colors in (
        ('library-logo-appbar', (20, 24, 500, 419), clear, on_light),
        ('library-logo-appbar-dark', (20, 24, 500, 419), clear, on_dark),
        ('library-logo-appbar-transparent', (190, 160, 675, 566), clear, on_light),
        ('library-logo-appbar-black-background', (140, 150, 622, 580), black, on_dark),
        ('planet-library-logo-header', (3, 4, 97, 80), clear, on_light),
        ('library-logo-transparent', (120, 200, 1134, 1054), clear, on_light),
        ('library-logo-black-background', (120, 200, 1134, 1054), black, on_dark),
        ('library-logo-with-name-transparent', (290, 200, 1000, 770), clear, on_light),
        ('library-logo-with-name-black-background', (320, 220, 975, 790), black, on_dark),
        ('planet-library-logo-512', (40, 60, 472, 452), clear, on_light),
        ('planet-library-share-en', (82, 106, 153, 168), paper, on_light),
        ('planet-library-share-ja', (82, 106, 153, 168), paper, on_light),
    ):
        replace_mark(brand / f'{name}.png', box, background, *colors)
    for name in ('library-logo-appbar', 'library-logo-appbar-dark'):
        shutil.copy(brand / f'{name}.png', LOGO / f'{name}.png')


if __name__ == '__main__':
    build_logo()
    build_app_icons()
    build_web()
