// "Logos" and "Color ref" tabs: separating logos out of their clip groups, and the
// 2 x 2 in reference swatch.
import { LIBRARY, specCSS, cmykToCSS } from './livetext.js?v=21';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LIB = Object.fromEntries(LIBRARY.map(l => [l.name, l]));

// ------------------------------------------------------------ reference swatch geometry
// Matches SG swatch example.ai: swatch name ABOVE a 2 x 2 in square, Myriad Pro Regular
// 22.91 pt, centred, baseline 5.79 pt above the square, K 100 black; whole block 2 x 2.347 in.
export const REF = { size: 2, blockH: 2.347, labelH: 0.347, fontPt: 22.91, baselinePt: 5.79, font: 'MyriadPro-Regular', minClear: 0.5 };

// "KellyGreen" -> "KELLY GREEN", "Royal_Blue2" -> "ROYAL BLUE 2"
export function refLabel(name) {
  return String(name || '').replace(/[_\-]+/g, ' ').replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/([0-9])([A-Za-z])/g, '$1 $2')
    .replace(/\s+/g, ' ').trim().toUpperCase();
}

const isBW = (key, c) => {
  if (key === 'other' || !c) return true;
  if (c.kind === 'spot') return /(black|white)$/i.test(c.name) || /^\[?(registration|none)\]?$/i.test(c.name);
  if (c.kind === 'cmyk') { const [C, M, Y, K] = c.v; return K >= 95 || (C <= 3 && M <= 3 && Y <= 3 && K <= 3); }
  if (c.kind === 'rgb') return c.v.every(v => v <= 0.06) || c.v.every(v => v >= 0.94);
  return true;
};
const pct = x => (x * 100).toFixed(x < 0.1 ? 1 : 0) + '%';
export function colorName(c) {
  if (!c) return 'gradient / image';
  if (c.kind === 'spot') return c.name + (c.tint < 0.999 ? ` ${Math.round(c.tint * 100)}% tint` : '');
  if (c.kind === 'cmyk') return `CMYK ${c.v.map(v => Math.round(v)).join('/')}`;
  return `RGB ${c.v.map(v => Math.round(v * 255)).join('/')}`;
}
export function colorCSS(c) {
  if (!c) return '#bbb';
  if (c.kind === 'spot') return c.alt ? cmykToCSS(c.alt) : LIB[c.name] ? cmykToCSS(LIB[c.name].v) : '#999';
  if (c.kind === 'cmyk') return cmykToCSS(c.v);
  return `rgb(${c.v.map(v => Math.round(v * 255)).join(',')})`;
}

// Most-used colour of a design by visible area inside the garments (all sizes together).
// Black and white are skipped, gradients/images don't count. Returns {ranked, auto, problem}.
export function designColors(g) {
  const tot = new Map(); let all = 0;
  for (const f of g.files) {
    const m = f.cmap; if (!m) continue;
    m.keys.forEach((k, i) => {
      const n = m.counts[i]; if (!n) return;
      all += n;
      const t = tot.get(k) || { key: k, c: m.info[i], n: 0 };
      t.n += n; tot.set(k, t);
    });
  }
  const ranked = [...tot.values()].map(t => ({ ...t, share: all ? t.n / all : 0 })).sort((a, b) => b.n - a.n);
  const cands = ranked.filter(t => !isBW(t.key, t.c));
  const top = cands[0];
  let auto = null, problem = '';
  if (!top) problem = 'No color other than black and white was found.';
  else if (top.c.kind === 'spot' && top.c.tint >= 0.999) auto = specFor(top.c);
  else problem = `The most-used color (${colorName(top.c)}, ${pct(top.share)} of the garment) isn't a named swatch. It may be a custom color or a vendor export error.`;
  return { ranked, cands, top, auto, problem };
}
function specFor(c) {
  return LIB[c.name] ? { kind: 'lib', name: c.name, v: c.alt || LIB[c.name].v } : { kind: 'swatch', name: c.name, v: c.alt || null };
}

// What the design's reference swatch is right now (auto or the user's pick). null = none chosen.
export function refSpec(g) {
  if (!g.ref.on) return null;
  if (g.ref.pick) return g.ref.pick;
  return g.ref.colors?.auto || null;
}
export function refEntry(g, f) {
  const spec = refSpec(g);
  if (!spec || !f.refSpot) return null;
  const sw = { kind: spec.kind === 'custom' ? 'custom' : spec.kind, name: spec.name };
  if (spec.kind === 'custom') sw.v = spec.v;
  // x, y = top-left of the whole block (inches from the artboard's top-left); the square starts labelH lower
  return { x: +f.refSpot.x.toFixed(3), y: +f.refSpot.y.toFixed(3), size: REF.size, blockH: REF.blockH, labelH: REF.labelH,
           baselinePt: REF.baselinePt, label: refLabel(spec.name), font: REF.font, fontPt: REF.fontPt, swatch: sw };
}
export function refProblems(g, f) {
  const out = [];
  if (!g.ref.on) return out;
  if (!refSpec(g)) out.push(['warn', 'Reference color: ' + (g.ref.colors?.problem || 'no swatch chosen.') + ' Choose one on the Color ref tab.']);
  if (!f.refSpot) out.push(['warn', 'Reference color: there is no empty space big enough for the 2 in swatch on this file.']);
  else if (f.refSpot.clearance < REF.minClear) out.push(['warn', `Reference color: only ${f.refSpot.clearance.toFixed(2)} in of empty space around the swatch. Check it isn't too close to a cut line.`]);
  return out;
}

// Preview: the square + label, drawn on the live-text canvas.
export function drawRef(ctx, g, f, scale) {
  const e = refEntry(g, f);
  if (!e) return;
  const spec = refSpec(g);
  const x = e.x * 72 * scale, sqY = (e.y + e.labelH) * 72 * scale, s = e.size * 72 * scale;
  ctx.save();
  ctx.fillStyle = spec.kind === 'custom' ? cmykToCSS(spec.v) : specCSS(spec) || '#999';
  ctx.fillRect(x, sqY, s, s);
  ctx.fillStyle = '#231f20';
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  let pt = e.fontPt * scale;
  ctx.font = `${pt}px "Myriad Pro", "MyriadPro-Regular", "Helvetica Neue", Arial, sans-serif`;
  const w = ctx.measureText(e.label).width;
  if (w > s) { pt *= s / w; ctx.font = `${pt}px "Myriad Pro", "MyriadPro-Regular", "Helvetica Neue", Arial, sans-serif`; }
  ctx.fillText(e.label, x + s / 2, sqY - e.baselinePt * scale);
  ctx.restore();
}

// ------------------------------------------------------------ Color ref tab
export function renderRefPanel(el, g, f, onChange) {
  const col = g.ref.colors || { ranked: [], cands: [] };
  const spec = refSpec(g);
  const files = new Map(); // swatches used in this design's files
  for (const t of col.ranked) if (t.c && t.c.kind === 'spot' && t.c.tint >= 0.999) files.set(t.c.name, t);
  const cur = g.ref.pick ? (g.ref.pick.kind === 'custom' ? 'custom' : 'n:' + g.ref.pick.name) : 'auto';
  const opts = [['auto', col.auto ? `Detected: ${col.auto.name}` : 'Detected: none (pick one)']];
  for (const [n, t] of files) opts.push(['n:' + n, `${n} · ${pct(t.share)} of garment${LIB[n] ? '' : ' · file swatch'}`]);
  for (const l of LIBRARY) if (!files.has(l.name)) opts.push(['n:' + l.name, l.name]);
  opts.push(['custom', 'Custom color…']);
  const top = col.cands.slice(0, 5).map(t => `<div class="ref-row"><span class="chip" style="background:${colorCSS(t.c)}"></span><span>${esc(colorName(t.c))}</span><span class="meta">${pct(t.share)}</span></div>`).join('');
  const sp = f.refSpot;
  el.innerHTML = `
    <div class="lt-make" style="margin-top:12px">
      <label class="chk"><input type="checkbox" id="ref-on" ${g.ref.on ? 'checked' : ''}> Add the 2 × 2 in reference swatch</label>
    </div>
    <div ${g.ref.on ? '' : 'class="dim"'}>
      ${col.problem && !g.ref.pick ? `<div class="flag warn" style="margin:8px 0">${esc(col.problem)} Pick the swatch below.</div>` : ''}
      <div class="lt-row"><label>Swatch</label><div class="lt-color">${spec ? `<span class="chip" style="background:${spec.kind === 'custom' ? cmykToCSS(spec.v) : specCSS(spec)}"></span>` : '<span class="chip"></span>'}<select id="ref-pick">${opts.map(([v, l]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div></div>
      ${cur === 'custom' ? `
        <div class="lt-row"><label>Name</label><div><input id="ref-cname" type="text" value="${esc(g.ref.pick.name)}" placeholder="e.g. TeamTeal"></div></div>
        <div class="lt-row"><label>CMYK</label><div class="cmyk">${['C', 'M', 'Y', 'K'].map((k, i) => `<input id="ref-c${i}" type="number" min="0" max="100" step="1" value="${g.ref.pick.v[i]}" aria-label="${k}">`).join('')}</div></div>` : ''}
      <div class="lt-row"><label>Label</label><div><b>${esc(spec ? refLabel(spec.name) : '—')}</b> <span class="meta">Myriad Pro Regular</span></div></div>
      <h4>Most-used colors in this design</h4>
      ${top || '<div class="empty">No colors found.</div>'}
      <p class="meta">By area inside the garment, all sizes together. Black, white and gradients don't count.</p>
      <h4>This size</h4>
      <div class="hint">${sp ? `Placed in the most open space: ${sp.x.toFixed(1)} in from the left, ${sp.y.toFixed(1)} in from the top, with ${sp.clearance.toFixed(1)} in clear around it.` : 'No empty space big enough on this file.'}</div>
      <p class="meta">Each size gets its own spot. The swatch and label are built in Illustrator by LiveTextBatch.jsx.</p>
    </div>`;
  el.querySelector('#ref-on').onchange = e => { g.ref.on = e.target.checked; onChange(); };
  el.querySelector('#ref-pick').onchange = e => {
    const v = e.target.value;
    if (v === 'auto') g.ref.pick = null;
    else if (v === 'custom') g.ref.pick = { kind: 'custom', name: g.ref.pick?.name || '', v: g.ref.pick?.v || (col.top?.c?.kind === 'cmyk' ? col.top.c.v.map(Math.round) : [0, 0, 0, 0]) };
    else {
      const n = v.slice(2), t = files.get(n);
      g.ref.pick = t ? specFor(t.c) : { kind: 'lib', name: n, v: LIB[n]?.v };
    }
    onChange();
  };
  const nm = el.querySelector('#ref-cname');
  if (nm) nm.onchange = () => { g.ref.pick.name = nm.value.trim().replace(/\s+/g, ' '); onChange(); };
  for (let i = 0; i < 4; i++) {
    const inp = el.querySelector('#ref-c' + i);
    if (inp) inp.onchange = () => { const v = Math.max(0, Math.min(100, +inp.value || 0)); g.ref.pick.v[i] = v; onChange(); };
  }
}

// ------------------------------------------------------------ Logos tab
// items: [{key, kind:'art'|'text'|'low', label, on, files:Set, thumb}]
export function renderLogosPanel(el, g, f, state, items, onToggleAll, onToggle) {
  const total = g.files.length;
  const row = it => `<div class="item">
      <div class="thumb">${it.thumb ? `<img alt="" src="${it.thumb}">` : ''}</div>
      <div><div class="label">${esc(it.label)}</div><div class="why">${it.kind === 'art' ? 'Placed artwork' : it.kind === 'text' ? 'Lettering, not personalization' : 'Possible lettering, low confidence'} · in ${it.files.size}/${total} size${total === 1 ? '' : 's'}</div></div>
      <label class="switch" title="${it.on ? 'Will be separated' : 'Stays where it is'}"><input type="checkbox" data-logo="${esc(it.key)}" ${it.on ? 'checked' : ''} aria-label="Separate ${esc(it.label)}"><span></span></label>
    </div>`;
  const sec = (title, list) => list.length ? `<h4>${title}</h4>` + list.map(row).join('') : '';
  el.innerHTML = `
    <div class="lt-make" style="margin-top:12px">
      <label class="chk"><input type="checkbox" id="logos-on" ${state.logosOn ? 'checked' : ''}> Separate logos <span class="badge">experimental</span></label>
    </div>
    <p class="meta">Takes each logo out of the panel and clip group it sits in and puts it on top of everything, unchanged, so it can be moved or resized. In Illustrator it goes on its own "Logos" layer. Applies to every design.</p>
    <div ${state.logosOn ? '' : 'class="dim"'}>
      ${sec('Artwork logos', items.filter(i => i.kind === 'art'))}
      ${sec('Text logos', items.filter(i => i.kind === 'text'))}
      ${sec('Possible text, low confidence', items.filter(i => i.kind === 'low'))}
      ${items.length ? '' : '<div class="empty">No logos found in this design.</div>'}
      <p class="meta" style="margin-top:12px">Lettering switched on in the Remove tab is personalization and is never treated as a logo. Everything else listed here stays flat artwork.</p>
    </div>`;
  el.querySelector('#logos-on').onchange = e => onToggleAll(e.target.checked);
  el.querySelectorAll('input[data-logo]').forEach(inp => inp.onchange = () => onToggle(inp.dataset.logo, inp.checked));
}
