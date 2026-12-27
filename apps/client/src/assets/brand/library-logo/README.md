# Library logo assets

A solid planet crossed by an orbit that joins two nodes. The orbit is cut out of
the planet with a real transparent gap, so the mark works on any background.

Do not edit these files by hand. The geometry lives in
`apps/client/scripts/build-brand-assets.py`, which rewrites everything here plus
the app icons, favicons, landing page logos and plugin icons:

```bash
uv run --with pillow apps/client/scripts/build-brand-assets.py
```

## Variants

- `master.svg`: canonical two-color mark.
- `primary-white.svg`: canonical mark on an explicit white canvas.
- `app-icon.svg`: heavier orbit and wider gap for small sizes.
- `app-icon-dark.svg`: `app-icon.svg` on a transparent canvas for dark backgrounds.
- `monochrome.svg`: one-color print and embossing source.
- `monochrome-black.svg`: black reproduction on white.
- `monochrome-blue.svg`: electric-blue reproduction on white.
- `knockout-white.svg`: one-color white reproduction on navy.
- `grayscale.svg`: two-tone grayscale reproduction.
- `reverse.svg`: dark-background treatment.
- `badge-dark.svg`: dark rounded-square application badge.
- `badge-light.svg`: light rounded-square application badge.

## Palette

- Navy: `#07172f`
- Blue: `#1557ff`
- Reverse blue: `#4d7cff`
- White: `#ffffff`

Raster exports are kept under `png/`.
