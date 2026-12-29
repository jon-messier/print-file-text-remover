// Live text: works out, for each print file, exactly what LiveTextBuilder v12 would build
// (SKU/size detection, presets, stacking, front alignment), and where. The Illustrator
// batch script reads the resulting manifest and builds the real text.
import { panelSpan } from './engine.js?v=31';
import { FINISHED_PRESETS } from './presets-finished.js?v=31';
import { PRESETS, BASE_ALIAS, FULL_ALIAS, SIZE_ORDER, LIBRARY } from './livetext-data.js?v=31';

export { LIBRARY };
export const PT = 72;
const ZERO_RATIO = 1.24;
const LIB = Object.fromEntries(LIBRARY.map(l => [l.name, l]));
// presets measured from finished production files win over the v12 table (and its cut aliases)
for (const [sku, sizes] of Object.entries(FINISHED_PRESETS)) PRESETS[sku] = { ...(PRESETS[sku] || {}), ...sizes };
const SKU_LIST = Object.keys(PRESETS).sort();

// ------------------------------------------------------------ detection (port of v12 detect())
function normSize(t) {
  t = String(t).toUpperCase();
  const map = { XXL: '2XL', XXXL: '3XL', XXXXL: '4XL', '2X': '2XL', '3X': '3XL', '4X': '4XL', SM: 'S', SMALL: 'S', MED: 'M', MEDIUM: 'M', LG: 'L', LARGE: 'L' };
  return map[t] || t;
}
// Cut-pattern aliases come from the LiveTextBuilder script (v13 adds SLSC102 -> SLSB102).
const ALL_BASE_ALIAS = { ...BASE_ALIAS };

function resolveSku(full) {
  full = full.toUpperCase();
  if (PRESETS[full]) return { sku: full, via: '' };
  if (FULL_ALIAS[full] && PRESETS[FULL_ALIAS[full]]) return { sku: FULL_ALIAS[full], via: full };
  const base = full.substr(0, 7), suf = full.substr(7);
  if (ALL_BASE_ALIAS[base] && PRESETS[ALL_BASE_ALIAS[base] + suf]) return { sku: ALL_BASE_ALIAS[base] + suf, via: full };
  return null;
}
// the measured cut a SKU maps to, whether or not that cut has presets
function cutOf(full) {
  full = full.toUpperCase();
  if (FULL_ALIAS[full]) return FULL_ALIAS[full];
  const base = full.substr(0, 7), suf = full.substr(7);
  return ALL_BASE_ALIAS[base] ? ALL_BASE_ALIAS[base] + suf : full;
}
const abDiff = (p, w, h) => Math.max(Math.abs(p.abW - w), Math.abs(p.abH - h));

// path: full relative path (folder names count, e.g. "SLVB124G - Black/SM_109433.1_YS.pdf")
export function detect(path, abW, abH) {
  const name = path.split('/').pop().replace(/\.[^.]+$/, '');
  const tokens = name.split(/[_\s]+/);
  const size = tokens.length ? normSize(tokens[tokens.length - 1]) : '';
  // SKU from the file name first, then from the nearest folder that names one
  const parts = [name, ...path.split('/').slice(0, -1).reverse()];
  let m = null;
  for (const p of parts) { m = p.match(/(SL[A-Z]{2}\d{3})([AYGL])/i); if (m) break; }
  let res = m ? resolveSku(m[1] + m[2]) : null;
  if (res && !PRESETS[res.sku][size] && size.charAt(0) === 'Y') {
    const alt = resolveSku(m[1] + 'Y');
    if (alt && PRESETS[alt.sku][size]) res = alt;
  }
  if (res && PRESETS[res.sku][size]) return { sku: res.sku, size, how: m.input === name ? 'file name' : 'folder name', via: res.via };
  if (res && abW && abH) {
    // Size isn't in the file name (e.g. SM_111042_3_inner): match the artboard against this SKU's sizes.
    let best = null, bestD = 1e9;
    for (const s of Object.keys(PRESETS[res.sku])) {
      const d = abDiff(PRESETS[res.sku][s], abW, abH);
      if (d < bestD) { bestD = d; best = s; }
    }
    if (best && bestD <= 0.05) return { sku: res.sku, size: best, how: (m.input === name ? 'file name' : 'folder name') + ' + artboard size', via: res.via };
  }
  if (m) {
    // The name says which SKU this is, but that cut has no measurements for this size.
    // Don't guess a different SKU from the artboard; say what's missing instead.
    const named = (m[1] + m[2]).toUpperCase();
    return { sku: null, size, named, cut: cutOf(named), noPreset: true, how: m.input === name ? 'file name' : 'folder name' };
  }
  let best = null, bestD = 1e9;
  const known = SIZE_ORDER.includes(size);
  for (const sku of SKU_LIST) for (const s of Object.keys(PRESETS[sku])) {
    if (known && s !== size) continue;
    const d = abDiff(PRESETS[sku][s], abW, abH);
    if (d < bestD) { bestD = d; best = { sku, size: s }; }
  }
  if (best && bestD <= (known ? 0.15 : 0.05)) return { ...best, how: known ? 'artboard size + size in file name' : 'artboard size', via: '' };
  return null;
}

export const presetFor = (sku, size) => (PRESETS[sku] && PRESETS[sku][size]) || null;

// ------------------------------------------------------------ settings
export const STOCK = c => ({ kind: 'lib', name: c });
const DBL = () => ({ dbl: null, stroke2: STOCK('SquadWhite'), sw2: null });
// Arched names: the oval every finished file uses (1037.27 x 581.14 pt), tracking 30.
export const ARCH_STD = { w: 14.4065, h: 8.0714, tracking: 30 };
const ARCH = () => ({ arch: null, archShape: 'std', archW: null, archH: null, tracking: ARCH_STD.tracking });
// Oval for an arched name. 'vendor': same proportions as the standard oval, as curved at its top as
// the vendor's arch (r = radius through the middle of the vendor's letters).
export function archOval(st, arch) {
  const k = ARCH_STD.w / ARCH_STD.h;
  if (st.archShape === 'vendor' && arch) { const w = 2 * (arch.r / PT) / k; return { w: +w.toFixed(4), h: +(w / k).toFixed(4) }; }
  if (st.archShape === 'custom' && st.archW > 0 && st.archH > 0) return { w: st.archW, h: st.archH };
  return { w: ARCH_STD.w, h: ARCH_STD.h };
}
// Width of the outermost outline of a line spec (what the height and placement measure to).
export function edgeOf(L) {
  if (!L || !L.stroke || L.stroke.kind === 'none' || !(L.sw > 0)) return 0;
  return L.stroke2 && L.stroke2.kind !== 'none' && L.sw2 > 0 ? Math.max(L.sw, L.sw2) : L.sw;
}
export function defaultSettings(saved) {
  const font = saved?.font || '';
  const base = {
    makeName: true, makeNumber: true, makeFront: true,   // each line on its own; placement never changes
    styleFrom: 'vendor',      // vendor | mine
    backPlacement: 'preset',  // preset | vendor
    // dbl: double outline - null = automatic (on when the vendor file has one), true/false = forced.
    // stroke2/sw2: the outer outline; sw2 is its full Illustrator weight (null = 2 x sw, so both
    // outlines show the same thickness).
    // arch: arched back name - null = automatic (on when the vendor's name is arched), true/false = forced.
    // archShape: 'std' = the standard oval from the finished files, 'vendor' = the vendor's curve, 'custom' = archW x archH.
    name: { font: saved?.nameFont || font, fill: STOCK('SquadWhite'), stroke: STOCK('SquadBlack'), sw: 20, ...DBL(), ...ARCH() },
    number: { font: saved?.numberFont || font, fill: STOCK('SquadWhite'), stroke: STOCK('SquadBlack'), sw: 20, ...DBL() },
    front: { linked: true, font: saved?.numberFont || font, fill: STOCK('SquadWhite'), stroke: STOCK('SquadBlack'), sw: 20, ...DBL(), align: saved?.frontAlign || 'auto' },
    sizes: { numH: null, nameH: null, gap: null, below: null, fH: null }, // null = SKU standard
  };
  return base;
}

// Map a color found in the vendor file to a color spec the script understands.
export function vendorColorSpec(c) {
  if (!c) return null;
  if (c.kind === 'spot' && c.tint >= 0.999) {
    // Spot colors go by name: in Illustrator the text uses the file's own swatch of that
    // name. v = the file's ink values, used only to draw the preview the same color.
    const spec = LIB[c.name] ? STOCK(c.name) : { kind: 'swatch', name: c.name };
    if (c.alt) spec.v = c.alt;
    return spec;
  }
  if (c.kind === 'cmyk') return { kind: 'cmyk', v: c.v.map(v => Math.round(v * 100) / 100) };
  return null; // RGB or tinted spot: not a production color, user must choose
}

export function specLabel(s) {
  if (!s || s.kind === 'none') return 'None';
  if (s.kind === 'lib') return s.name;
  if (s.kind === 'swatch') return s.name + ' (file swatch)';
  if (s.kind === 'cmyk') return Array.isArray(s.v) ? `C${s.v[0]} M${s.v[1]} Y${s.v[2]} K${s.v[3]}` : 'CMYK (missing values)';
  return '?';
}
// Screen preview of a CMYK ink mix: each ink filters the light like real process inks
// (a plain 1-C formula shows 100/0/100/0 as neon lime; on press it's a mid green).
const INKS = [[0, 174, 239], [236, 0, 140], [255, 242, 0], [35, 31, 32]];
export function cmykToCSS(v) {
  const out = [255, 255, 255];
  v.forEach((pct, i) => {
    const t = Math.max(0, Math.min(1, pct / 100));
    for (let ch = 0; ch < 3; ch++) out[ch] *= 1 - t * (1 - INKS[i][ch] / 255);
  });
  return `rgb(${out.map(Math.round).join(',')})`;
}
export function specCSS(s) {
  if (!s || s.kind === 'none') return null;
  // the file's own values when known (what the swatch looks like in that file), else the stock values
  let v = s.kind === 'cmyk' ? s.v : (s.v || LIB[s.name]?.v || null);
  if (!v) return '#999';
  return cmykToCSS(v);
}

// ------------------------------------------------------------ roles in a file
// Which removed placeholder is the back name, back number, front number.
export function findRoles(f) {
  const pick = role => f.cands.filter(x => x.role === role).sort((a, b) => b.c.heightIn - a.c.heightIn)[0] || null;
  return { name: pick('name'), back: pick('back'), front: pick('front') };
}

// visible box (glyphs + half the outline stroke) in page points, y up
// An arched name is measured by its letter at the top of the arch.
function visBox(x) {
  const h = Math.max(x.c.strokeWidthPt, x.c.stroke2WidthPt || 0) / 2, b = x.c.arch && x.role === 'name' ? x.c.arch.apexBox : x.c.glyphBox;
  return [b[0] - h, b[1] - h, b[2] + h, b[3] + h];
}

// ------------------------------------------------------------ the spec for one file
export function fileSpec(f, ls) {
  const mb = f.analysis.mediaBox;
  const abW = (mb[2] - mb[0]) / PT, abH = (mb[3] - mb[1]) / PT;
  const det = detect(f.path, abW, abH);
  const p = det && det.sku ? presetFor(det.sku, det.size) : null;
  const roles = findRoles(f);
  const notes = [], problems = [];
  const toIn = { x: v => (v - mb[0]) / PT, y: v => (mb[3] - v) / PT };

  if (!det) problems.push("Couldn't work out the SKU and size from the file or folder name, and the artboard doesn't match a preset.");
  else if (det.noPreset && ls.backPlacement !== 'vendor') problems.push(`${det.named}${det.cut !== det.named ? ` (same cut as ${det.cut})` : ''} has no measured ${det.size || ''} placement in the v12 presets. Use "Where vendor's text was", or add the measurements to v12.`);
  else if (/^artboard/.test(det.how)) problems.push(`SKU guessed as ${det.sku} ${det.size} from the artboard size only. Check it, or put the SKU in the folder name.`);
  else if (p && abDiff(p, abW, abH) > 0.1) notes.push(`Artboard is ${abW.toFixed(2)} × ${abH.toFixed(2)} in; the ${det.sku} ${det.size} preset expects ${p.abW} × ${p.abH} in.`);

  // styles: vendor colors/stroke weight where the vendor file has production colors
  const style = (base, role) => {
    const s = { ...base };
    if (ls.styleFrom === 'vendor' && role) {
      const fc = vendorColorSpec(role.c.fillColor);
      if (fc) s.fill = fc;
      if (role.c.strokeColor) {
        const sc = vendorColorSpec(role.c.strokeColor);
        if (sc) s.stroke = sc;
        s.sw = Math.round(role.c.strokeWidthPt * 4) / 4;
      } else { s.stroke = { kind: 'none' }; s.sw = 0; }
    }
    // double outline: automatic unless the checkbox was set
    const found = !!(role && role.c.stroke2WidthPt > 0);
    s.dblFound = found;
    s.dblOn = base.dbl == null ? found : !!base.dbl;
    const r4 = v => Math.round(v * 4) / 4;
    if (s.dblOn && s.stroke?.kind !== 'none' && s.sw > 0) {
      const vc = ls.styleFrom === 'vendor' && found ? vendorColorSpec(role.c.stroke2Color) : null;
      if (ls.styleFrom === 'vendor' && found) { s.stroke2 = vc || base.stroke2; s.sw2 = r4(role.c.stroke2WidthPt); }
      else { s.stroke2 = base.stroke2; s.sw2 = base.sw2 != null && base.sw2 > 0 ? base.sw2 : r4(2 * s.sw); }
      if (!s.stroke2 || s.stroke2.kind === 'none') s.stroke2 = STOCK('SquadWhite');
    } else { s.stroke2 = { kind: 'none' }; s.sw2 = 0; }
    return s;
  };
  const nameSt = style(ls.name, roles.name);
  const numSt = style(ls.number, roles.back);
  // linked = same font, colors and stroke as the back number (as in v12)
  const frontSt = ls.front.linked ? { ...numSt } : style(ls.front, roles.front);

  const std = p ? { numH: p.numH, nameH: p.nameH, gap: p.gap, below: p.below } : { numH: 8, nameH: 2, gap: 1, below: false };
  const sz = {
    numH: ls.sizes.numH ?? std.numH, nameH: ls.sizes.nameH ?? std.nameH,
    gap: ls.sizes.gap ?? std.gap, below: ls.sizes.below ?? std.below,
  };
  // "Where vendor's text was" also follows the vendor's order (name above or below the number)
  let vendorBelow = null;
  if (roles.name && roles.back) {
    const nb = visBox(roles.name), bb = visBox(roles.back);
    const r = p ? p.rot : (roles.name.ocr.rot === 180 ? 180 : 0);
    const nameHigher = (nb[1] + nb[3]) / 2 > (bb[1] + bb[3]) / 2;     // PDF y goes up
    vendorBelow = r === 180 ? nameHigher : !nameHigher;
  }
  if (ls.backPlacement === 'vendor' && ls.sizes.below == null && vendorBelow != null) sz.below = vendorBelow;
  // "Where vendor's text was" with both found: keep the vendor's spacing between name and number
  // (unless a gap was typed in)
  let vendorGap = null;
  if (roles.name && roles.back) {
    const nb = visBox(roles.name), bb = visBox(roles.back);
    const g = Math.max(nb[1] - bb[3], bb[1] - nb[3]) / PT;             // space between the two boxes, inches
    if (g >= 0 && g <= 3) vendorGap = +g.toFixed(3);
  }
  if (ls.backPlacement === 'vendor' && ls.sizes.gap == null && vendorGap != null) sz.gap = vendorGap;
  // No back name: no name slot and no gap, so the number moves up to where the name would start.
  if (!ls.makeName) { sz.nameH = 0; sz.gap = 0; }
  // arched back name: automatic unless the checkbox was set
  const vArch = roles.name && roles.name.c.arch;
  let archFound = !!vArch;
  if (vArch) {   // only an arch whose top points up the garment
    const r = p ? p.rot : (roles.name.ocr.rot === 180 ? 180 : 0);
    if ((r === 180 ? -1 : 1) * vArch.u[1] < 0) { archFound = false; notes.push("The vendor's name curves downward (a smile); only upward arches are built, so it's made straight."); }
  }
  const archOn = ls.name.arch == null ? archFound : !!ls.name.arch;
  const archSpec = archOn && ls.makeName ? { ...archOval(ls.name, archFound ? vArch : null), tracking: Number.isFinite(ls.name.tracking) ? ls.name.tracking : ARCH_STD.tracking } : null;
  if (archOn && ls.name.archShape === 'vendor' && !archFound) notes.push("No vendor arch to copy the curve from; using the standard oval.");
  const fStd = p ? p.fH : (/[YG]$/.test(det?.sku || '') ? 3 : 4);
  const fH = ls.sizes.fH ?? fStd;

  // ---- back placement
  let back = null;
  if (ls.makeName || ls.makeNumber) {
    let x, top, rot = p ? p.rot : 0, from;
    if (ls.backPlacement === 'vendor' && (roles.name || roles.back)) {
      if (!p) { const o = roles.name || roles.back; rot = o.ocr.rot === 180 ? 180 : 0; }
      if (roles.back) {
        // Anchor on the vendor's number: the 00 starts where the vendor's number starts, centred on it,
        // and the name (if made, and above it) sits its height + gap above. This way a missing or
        // extra name in the vendor file can't push the number up or down.
        const v = visBox(roles.back);
        x = toIn.x((v[0] + v[2]) / 2);
        const edge = rot === 180 ? toIn.y(v[1]) : toIn.y(v[3]);       // the number's garment-top edge
        const above = !sz.below && ls.makeName ? sz.nameH + sz.gap : 0;
        top = rot === 180 ? edge + above : edge - above;
      } else {
        const v = visBox(roles.name);                                  // name only: the name starts where it was
        x = toIn.x((v[0] + v[2]) / 2);
        const edge = rot === 180 ? toIn.y(v[1]) : toIn.y(v[3]);
        const above = sz.below && ls.makeNumber ? sz.numH + sz.gap : 0;
        top = rot === 180 ? edge + above : edge - above;
      }
      from = "vendor's text position";
    } else if (p) {
      x = p.x; top = p.top; from = p.from ? `SKU preset (${p.from})` : 'SKU preset';
    } else {
      if (!det?.noPreset) problems.push('No preset for this file, so the back can only go where the vendor\'s text was.');
    }
    if (x != null) back = { x, top, rot, from };
    if (!roles.name && !roles.back) notes.push('No NAME / 00 was found on the back to compare with.');
  }

  // ---- front placement: exact from the vendor's front number when we found it
  let front = null, frontAuto = null;
  if (ls.makeFront) {
    let a = ls.front.align;
    const rot = p && p.front ? p.front.rot : 0;
    // Auto: centre on the chest when the vendor's number is centred there (the preset's chest
    // centre), otherwise keep the vendor's right edge (numbers set to one side).
    let panelC = null;
    if (a === 'auto') {
      a = 'right';
      if (roles.front) {
        const v = visBox(roles.front), cx = toIn.x((v[0] + v[2]) / 2), cy = toIn.y((v[1] + v[3]) / 2), w = (v[2] - v[0]) / PT;
        const sp = f.occMap ? panelSpan(f.occMap, cx, cy) : null;
        if (sp && sp.r - sp.l > w + 2) {
          // measured panel: centred numbers go on the panel's centre line
          if (Math.abs(cx - sp.c) <= 0.75) { a = 'center'; panelC = sp.c; }
        } else if (p && p.front && p.front.c != null && Math.abs(cx - p.front.c) <= 0.5) a = 'center';
      }
      frontAuto = a;
    }
    if (p && p.front && p.front.exact && ls.backPlacement !== 'vendor') {
      // measured from finished files: the front number goes exactly where production put it
      const f0 = p.front;
      if (ls.front.align === 'auto') { a = 'center'; frontAuto = a; }
      const gr = f0.rot === 180 ? f0.l : f0.r, gl = f0.rot === 180 ? f0.r : f0.l;
      front = { x: a === 'right' ? gr : a === 'left' ? gl : f0.c, top: f0.top, rot: f0.rot, from: `SKU preset (${p.from || 'finished files'})` };
    } else if (roles.front) {
      const v = visBox(roles.front);
      const gr = rot === 180 ? v[0] : v[2], gl = rot === 180 ? v[2] : v[0];
      const x = panelC != null ? panelC : toIn.x(a === 'right' ? gr : a === 'left' ? gl : (v[0] + v[2]) / 2);
      const top = rot === 180 ? toIn.y(v[1]) : toIn.y(v[3]);
      front = { x, top, rot, from: "vendor's front number", vendorH: +((v[3] - v[1]) / PT).toFixed(2) };
      if (!(p && p.front)) notes.push('Front orientation not in the presets for this SKU; assumed upright.');
    } else if (p) {
      const f0 = p.front;
      if (f0) {
        const gr = f0.rot === 180 ? f0.l : f0.r, gl = f0.rot === 180 ? f0.r : f0.l;
        front = { x: a === 'right' ? gr : a === 'left' ? gl : f0.c, top: f0.top, rot: f0.rot, from: 'SKU preset (rough)' };
      } else {
        const c = { x: p.fHalf[0], y: p.fHalf[1] }, half = ZERO_RATIO * fH / 2;
        front = { x: a === 'right' ? c.x + half : a === 'left' ? c.x - half : c.x, top: c.y - fH / 2, rot: 0, from: 'front half of the artboard (no data)' };
      }
      notes.push("No front number found in the vendor file; using the rough preset position.");
    } else problems.push('No front number found and no preset to fall back on.');
  }

  for (const [label, st, on] of [['Name', nameSt, ls.makeName], ['Number', numSt, ls.makeNumber], ['Front number', frontSt, ls.makeFront]]) {
    if (!on) continue;
    if (!st.font) problems.push(`${label}: pick a font.`);
    if (st.fill?.kind === 'none') problems.push(`${label}: pick a fill color.`);
  }
  for (const [label, role] of [['name', roles.name], ['number', roles.back], ['front number', roles.front]]) {
    if (ls.styleFrom === 'vendor' && role) {
      if (!vendorColorSpec(role.c.fillColor)) notes.push(`Vendor's ${label} fill isn't a production swatch; using your fill color.`);
      if (role.c.strokeColor && !vendorColorSpec(role.c.strokeColor)) notes.push(`Vendor's ${label} outline isn't a production swatch; using your stroke color.`);
      if (role.c.stroke2Color && !vendorColorSpec(role.c.stroke2Color)) notes.push(`Vendor's ${label} outer outline isn't a production swatch; using your outer stroke color.`);
    }
  }

  const entry = {
    sku: det?.sku || '', size: det?.size || '', artboard: { w: +abW.toFixed(4), h: +abH.toFixed(4) },
    mkBack: !!back, mkFront: !!front, mode: 'preset', hideOriginal: false, tab: 0,
    name: { text: ls.makeName ? 'NAME' : '', font: nameSt.font, fill: nameSt.fill, stroke: nameSt.stroke, sw: nameSt.sw, stroke2: nameSt.stroke2, sw2: nameSt.sw2, height: sz.nameH, ...(archSpec ? { arch: archSpec } : {}) },
    number: { text: ls.makeNumber ? '00' : '', font: numSt.font, fill: numSt.fill, stroke: numSt.stroke, sw: numSt.sw, stroke2: numSt.stroke2, sw2: numSt.sw2, height: sz.numH },
    sizes: sz, rot: back?.rot ?? 0, x: back ? +back.x.toFixed(4) : null, top: back ? +back.top.toFixed(4) : null,
    front: front ? { text: '00', font: frontSt.font, fill: frontSt.fill, stroke: frontSt.stroke, sw: frontSt.sw, stroke2: frontSt.stroke2, sw2: frontSt.sw2, linked: !!ls.front.linked,
      height: fH, align: frontAuto || ls.front.align, x: +front.x.toFixed(4), top: +front.top.toFixed(4), rot: front.rot } : null,
    frontStd: fStd,
  };
  // Preview only: draw named swatches the way this file defines them (Illustrator uses the
  // file's swatch of that name too). The script ignores v for stock swatches.
  const spots = f.analysis.spots || {};
  for (const L of [entry.name, entry.number, entry.front]) if (L) for (const k of ['fill', 'stroke', 'stroke2'])
    if (L[k] && (L[k].kind === 'lib' || L[k].kind === 'swatch') && !L[k].v && spots[L[k].name]) L[k] = { ...L[k], v: spots[L[k].name] };
  const dbl = { name: { found: nameSt.dblFound, on: nameSt.dblOn }, number: { found: numSt.dblFound, on: numSt.dblOn }, front: { found: frontSt.dblFound, on: frontSt.dblOn } };
  const archInfo = { found: archFound, on: archOn, vendorOval: vArch ? archOval({ archShape: 'vendor' }, vArch) : null };
  return { entry, det, preset: p, roles, back, front, notes, problems, vendorBelow, vendorGap, dbl, arch: archInfo, frontAuto };
}

// ------------------------------------------------------------ preview (approximation of what Illustrator will build)
// lines: [{text, fontFamily, height(in), sw(pt), fill, stroke, box:{x0,y0,x1,y1} in pt y-up of the VISIBLE box, rot}]
export function measureLine(ctx, text, fam, heightIn, sw) {
  const hasStroke = sw > 0;
  ctx.font = `100px "${fam}", sans-serif`;
  const m = ctx.measureText(text);
  const inkH = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
  const targetInk = heightIn * PT - (hasStroke ? sw : 0);
  const k = targetInk / inkH; // pt per px at 100px
  return {
    size: 100 * k, // font size in pt
    l: -m.actualBoundingBoxLeft * k, r: m.actualBoundingBoxRight * k,
    t: -m.actualBoundingBoxAscent * k, b: m.actualBoundingBoxDescent * k, // baseline-relative, y down
    half: hasStroke ? sw / 2 : 0,
  };
}

// Lay out lines exactly like v12 buildBack/buildFront; returns ink boxes in pt (y up).
export function layout(ctx, spec, fontFamilyOf, mb) {
  const out = [];
  const abL = mb[0], abT = mb[3];
  if (spec.mkBack) {
    const s = spec.sizes, rot = spec.rot;
    const slots = s.below ? [['number', s.numH], ['name', s.nameH]] : [['name', s.nameH], ['number', s.numH]];
    const X = abL + spec.x * PT, T = abT - spec.top * PT;
    let off = 0;
    for (const [role, h] of slots) {
      const L = spec[role];
      if (!L.text) { off += h + s.gap; continue; }   // line switched off: its slot stays, nothing drawn
      const m = measureLine(ctx, L.text, fontFamilyOf(L.font), h, edgeOf(L));
      const w = m.r - m.l, inkH = m.b - m.t;
      let y0, y1;
      if (rot === 180) { y0 = T + off * PT + m.half; y1 = y0 + inkH; }
      else { y1 = T - off * PT - m.half; y0 = y1 - inkH; }
      out.push({ L, m, rot, ink: [X - w / 2, y0, X + w / 2, y1], fam: fontFamilyOf(L.font), arch: role === 'name' ? L.arch || null : null });
      off += h + s.gap;
    }
  }
  if (spec.mkFront && spec.front) {
    const f = spec.front, rot = f.rot;
    const m = measureLine(ctx, f.text, fontFamilyOf(f.font), f.height, edgeOf(f));
    const w = m.r - m.l, inkH = m.b - m.t;
    const X = abL + f.x * PT, T = abT - f.top * PT;
    let x0;
    const garmentRightIsLeft = rot === 180;
    if (f.align === 'center') x0 = X - w / 2;
    else {
      const anchorIsRightEdge = (f.align === 'right') !== garmentRightIsLeft;
      x0 = anchorIsRightEdge ? X - m.half - w : X + m.half;
    }
    const y0 = rot === 180 ? T + m.half : T - m.half - inkH;
    out.push({ L: f, m, rot, ink: [x0, y0, x0 + w, y0 + inkH], fam: fontFamilyOf(f.font) });
  }
  return out;
}

// Arched line: letters along the top of the oval, each turned to follow it, letter middles on the
// path, centred on the top; ink[] is the top letter's box, so its middle is the top of the oval.
function drawArch(ctx, ln, scale, mb) {
  const { L, m, rot, ink, fam } = ln, A = ln.arch;
  const ax = ((ink[0] + ink[2]) / 2 - mb[0]) * scale, ay = (mb[3] - (ink[1] + ink[3]) / 2) * scale;
  const rx = A.w * PT / 2 * scale, ry = A.h * PT / 2 * scale;
  ctx.save();
  ctx.translate(ax, ay);
  if (rot === 180) ctx.rotate(Math.PI);
  ctx.font = `${m.size * scale}px "${fam}", sans-serif`;
  ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
  const chars = [...L.text], track = (A.tracking || 0) / 1000 * m.size * scale;
  const adv = chars.map(c => ctx.measureText(c).width + track);
  const total = adv.reduce((a, b) => a + b, 0);            // Illustrator tracks after every letter, the last too
  // arc length along the oval from its top (canvas y down; the oval hangs below the top point)
  const N = 2000, T = [0], S = [0];
  for (let i = 1; i <= N; i++) {
    const t = -Math.PI + 2 * Math.PI * i / N, t0 = -Math.PI + 2 * Math.PI * (i - 1) / N;
    T.push(t); S.push(S[i - 1] + Math.hypot(rx * (Math.sin(t) - Math.sin(t0)), ry * (Math.cos(t0) - Math.cos(t))));
  }
  const half = S[N] / 2;
  const at = s => { let lo = 0, hi = N; const want = s + half; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (S[mid] < want) lo = mid; else hi = mid; } return T[lo]; };
  const midY = (m.t + m.b) / 2 * scale;   // letter middle, below the baseline is +
  const place = [];
  let pos = -total / 2;
  for (let i = 0; i < chars.length; i++) {
    const t = at(pos + (adv[i] - track) / 2);
    place.push({ c: chars[i], x: rx * Math.sin(t), y: ry * (1 - Math.cos(t)), a: Math.atan2(ry * Math.sin(t), rx * Math.cos(t)), w: adv[i] - track });
    pos += adv[i];
  }
  const stroke = specCSS(L.stroke), fill = specCSS(L.fill), stroke2 = specCSS(L.stroke2);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const pass = (fn) => { for (const p of place) { ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a); fn(p.c, -p.w / 2, -midY); ctx.restore(); } };
  if (stroke && L.sw > 0 && stroke2 && L.sw2 > 0) { ctx.lineWidth = L.sw2 * scale; ctx.strokeStyle = stroke2; pass((c, x, y) => ctx.strokeText(c, x, y)); }
  if (stroke && L.sw > 0) { ctx.lineWidth = L.sw * scale; ctx.strokeStyle = stroke; pass((c, x, y) => ctx.strokeText(c, x, y)); }
  if (fill) { ctx.fillStyle = fill; pass((c, x, y) => ctx.fillText(c, x, y)); }
  ctx.restore();
}

export function drawPreview(ctx, lines, scale, mb) {
  for (const ln of lines) {
    if (ln.arch) { drawArch(ctx, ln, scale, mb); continue; }
    const { L, m, rot, ink, fam } = ln;
    const cx = ((ink[0] + ink[2]) / 2 - mb[0]) * scale, cy = (mb[3] - (ink[1] + ink[3]) / 2) * scale;
    ctx.save();
    ctx.translate(cx, cy);
    if (rot === 180) ctx.rotate(Math.PI);
    ctx.font = `${m.size * scale}px "${fam}", sans-serif`;
    // draw so the ink box centre lands on (0,0)
    const ox = -((m.l + m.r) / 2) * scale, oy = -((m.t + m.b) / 2) * scale;
    const stroke = specCSS(L.stroke), fill = specCSS(L.fill), stroke2 = specCSS(L.stroke2);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    if (stroke && L.sw > 0 && stroke2 && L.sw2 > 0) {        // outer outline, under the inner one
      ctx.lineWidth = L.sw2 * scale; ctx.strokeStyle = stroke2;
      ctx.strokeText(L.text, ox, oy);
    }
    if (stroke && L.sw > 0) {
      ctx.lineWidth = L.sw * scale; ctx.strokeStyle = stroke;
      ctx.strokeText(L.text, ox, oy);
    }
    if (fill) { ctx.fillStyle = fill; ctx.fillText(L.text, ox, oy); }
    ctx.restore();
  }
}
