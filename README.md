# Print File Text Remover

Static site, with no build step and no server code. Everything runs in the user's browser.

## Deploy to Netlify
Drag this whole folder onto https://app.netlify.com/drop (or connect it to a repo with publish directory `.`).

## Files
- `index.html`, `css/app.css`: the page
- `js/engine.js`: PDF reading, text detection, path deletion (incremental save; original bytes kept)
- `js/ocr.js`: Tesseract OCR, one worker per CPU core (minus one), cached across sizes
- `js/app.js`: upload, review, per-design switches, zip export
- `vendor/`: Tesseract.js 5.1.1 + English model, pdf.js 4.10.38, JSZip 3.10.1 (all local; no CDN calls)

## Live text (v12 replacement)
- `js/livetext.js` and `js/livetext-data.js`: SKU/size detection, presets, stacking and front alignment, ported from LiveTextBuilder. `livetext-data.js` is generated from the script's PRESETS / BASE_ALIAS / FULL_ALIAS / SIZE_ORDER / LIBRARY (currently LiveTextBuilder_v13.jsx), so regenerate it whenever the presets change.
- `js/livepanel.js`: the Live text tab, Chrome font access, and the preview.
- `tools/LiveTextBatch.jsx`: the Illustrator script added to every download with `_live_text_manifest.json`. Its text-building functions are copied unchanged from v12. It does not change colour mode.
- `tools/SwitchOpenDocsToCMYK.jsx`: run on the opened `.ai` files afterwards; switches each to CMYK, saves and closes. (Illustrator ignores the colour-mode menu for documents a script opened, so this has to run on files you opened.)

## Detection (js/roles.js)
- Numbers: 1–2 glyph groups ≥ 1 in; whole, digits-only and digit-by-digit OCR, plus the front/back pair structure. Back number = biggest (≥ 3 in).
- Player name: NAME/PLAYER if read, otherwise the word centred next to the back number. Lettering that appears more than once (team names) is excluded.
- Every size of a design must agree: lettering is matched across sizes by glyph structure.
- Tested on 228 generated files across 46 fonts (block, slab, sans, condensed, serif, script, handwriting): 644/644 caught, 0 wrong removals. Corpus generator: tools/inject.py (not part of the site).

## Rules (edit in js/engine.js and js/app.js)
- `PLACEHOLDERS` in engine.js: words removed automatically (NAME, PLAYER, PLAYERNAME, 00)
- `OCR_TEXT` (85) / `OCR_LOW` (60) in app.js: confidence thresholds
- Design grouping: `SM_<order>.<n>_<size>.pdf` -> one design per folder + order number

## Logos (experimental, `js/engine.js` + `js/extras.js`)
- Placed-art logos: a form XObject that starts with a rectangle clip around its own artwork (the vendor's wrapper for every uploaded piece of art), drawn inside a panel and covering at most half of it.
- Text logos: lettering that isn't switched on as personalization (Remove tab).
- With "Separate logos" on, `buildCleanPDF` deletes each logo's `Do` (or its glyph paths) from the panel, drops the logo's own no-op rectangle clip, and redraws it at the end of the page content (original content wrapped in q/Q). Nothing else changes; the pixel check confirms it looks the same.
- LiveTextBatch.jsx checks the topmost items of the artwork layer against the logo boxes in the manifest and moves them to a "Logos" layer.

## Reference swatch (`colourMap` / `bestEmptySpot` in engine.js, Color ref tab)
- Each page is drawn at 8 px/in with one flat ID colour per fill colour (clips honoured) to get the visible area of every colour inside the garments. Black/white, tints and gradients are skipped; an unnamed (RGB/CMYK) winner is flagged for a manual pick.
- The 2 x 2.347 in block (square + label) goes where the distance to any artwork or the artboard edge is largest.
- LiveTextBatch.jsx draws it on a "Color reference" layer, like SG swatch example.ai: label (swatch name in spaced capitals) in Myriad Pro Regular 22.91 pt, centred, baseline 5.79 pt above a 2 x 2 in square filled with the swatch, no stroke. SwitchOpenDocsToCMYK.jsx sets the label to K 100 after the switch.
