// Outlined-text remover engine.
// Pure JS (browser + Node 18+). Parses a PDF, finds flattened text runs,
// and writes an incremental update that deletes the chosen paths while
// leaving every original byte of the file in place.

const enc = new TextEncoder();
const dec = new TextDecoder('latin1');

// ---------------------------------------------------------------- lexer
const WS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
const DELIM = new Uint8Array(256);
for (const c of '()<>[]{}/%') DELIM[c.charCodeAt(0)] = 1;

class Lexer {
  constructor(buf, pos = 0, end = buf.length) { this.b = buf; this.p = pos; this.end = end; }
  skipWS() {
    const b = this.b;
    while (this.p < this.end) {
      const c = b[this.p];
      if (WS[c]) { this.p++; continue; }
      if (c === 37) { while (this.p < this.end && b[this.p] !== 10 && b[this.p] !== 13) this.p++; continue; }
      break;
    }
  }
  // returns {k:kind, v:value, s:start, e:end}
  next() {
    this.skipWS();
    const b = this.b, s = this.p;
    if (s >= this.end) return null;
    const c = b[s];
    if (c === 47) { // name
      let p = s + 1;
      while (p < this.end && !WS[b[p]] && !DELIM[b[p]]) p++;
      this.p = p;
      let raw = dec.decode(b.subarray(s + 1, p));
      if (raw.includes('#')) raw = raw.replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      return { k: 'name', v: raw, s, e: p };
    }
    if (c === 40) { // literal string
      let p = s + 1, depth = 1;
      while (p < this.end && depth) {
        const d = b[p];
        if (d === 92) { p += 2; continue; }
        if (d === 40) depth++; else if (d === 41) depth--;
        p++;
      }
      this.p = p;
      return { k: 'str', v: b.subarray(s, p), s, e: p };
    }
    if (c === 60) {
      if (b[s + 1] === 60) { this.p = s + 2; return { k: '<<', s, e: s + 2 }; }
      let p = s + 1;
      while (p < this.end && b[p] !== 62) p++;
      this.p = p + 1;
      return { k: 'hex', v: b.subarray(s, p + 1), s, e: p + 1 };
    }
    if (c === 62 && b[s + 1] === 62) { this.p = s + 2; return { k: '>>', s, e: s + 2 }; }
    if (c === 91) { this.p = s + 1; return { k: '[', s, e: s + 1 }; }
    if (c === 93) { this.p = s + 1; return { k: ']', s, e: s + 1 }; }
    if (c === 123 || c === 125) { this.p = s + 1; return { k: 'op', v: String.fromCharCode(c), s, e: s + 1 }; }
    let p = s;
    while (p < this.end && !WS[b[p]] && !DELIM[b[p]]) p++;
    if (p === s) p = s + 1;
    this.p = p;
    const t = dec.decode(b.subarray(s, p));
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return { k: 'num', v: parseFloat(t), s, e: p, int: /^[+-]?\d+$/.test(t) };
    return { k: 'op', v: t, s, e: p };
  }
}

// ---------------------------------------------------------------- PDF objects
// values: number | {name} | {ref:[n,g]} | Array | Dict(Map) | {str:bytes} | {hex:bytes} | true/false/null
class Name { constructor(n) { this.name = n; } }
class Ref { constructor(n, g) { this.n = n; this.g = g; } }

function parseValue(lx, tok) {
  tok = tok || lx.next();
  if (!tok) throw new Error('unexpected EOF');
  switch (tok.k) {
    case 'name': return new Name(tok.v);
    case 'str': return { str: tok.v };
    case 'hex': return { hex: tok.v };
    case '[': {
      const arr = [];
      for (;;) {
        const t = lx.next();
        if (!t) throw new Error('unterminated array');
        if (t.k === ']') return arr;
        arr.push(parseRefOr(lx, t));
      }
    }
    case '<<': {
      const d = new Map();
      for (;;) {
        const t = lx.next();
        if (!t) throw new Error('unterminated dict');
        if (t.k === '>>') return d;
        if (t.k !== 'name') throw new Error('bad dict key');
        d.set(t.v, parseRefOr(lx, lx.next()));
      }
    }
    case 'num': return tok.v;
    case 'op':
      if (tok.v === 'true') return true;
      if (tok.v === 'false') return false;
      if (tok.v === 'null') return null;
      return { op: tok.v };
  }
  throw new Error('bad token ' + tok.k);
}

function parseRefOr(lx, tok) {
  if (tok.k === 'num' && tok.int) {
    const save = lx.p;
    const t2 = lx.next();
    if (t2 && t2.k === 'num' && t2.int) {
      const t3 = lx.next();
      if (t3 && t3.k === 'op' && t3.v === 'R') return new Ref(tok.v, t2.v);
    }
    lx.p = save;
    return tok.v;
  }
  return parseValue(lx, tok);
}

function serialize(v) {
  if (v === null) return 'null';
  if (v === true) return 'true';
  if (v === false) return 'false';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(+v.toFixed(6));
  if (v instanceof Name) return '/' + v.name.replace(/[^\x21-\x7e]|[#()<>\[\]{}\/%]/g, ch => '#' + ch.charCodeAt(0).toString(16).padStart(2, '0'));
  if (v instanceof Ref) return `${v.n} ${v.g} R`;
  if (Array.isArray(v)) return '[' + v.map(serialize).join(' ') + ']';
  if (v instanceof Map) { let s = '<<'; for (const [k, x] of v) s += serialize(new Name(k)) + ' ' + serialize(x); return s + '>>'; }
  if (v.str) return dec.decode(v.str);
  if (v.hex) return dec.decode(v.hex);
  throw new Error('cannot serialize');
}

async function inflate(bytes) {
  const ds = new DecompressionStream('deflate');
  const out = new Response(new Blob([bytes]).stream().pipeThrough(ds));
  return new Uint8Array(await out.arrayBuffer());
}
async function deflate(bytes) {
  const cs = new CompressionStream('deflate');
  const out = new Response(new Blob([bytes]).stream().pipeThrough(cs));
  return new Uint8Array(await out.arrayBuffer());
}

function lastIndexOf(buf, str, from = buf.length) {
  const s = enc.encode(str);
  outer: for (let i = Math.min(from, buf.length - s.length); i >= 0; i--) {
    for (let j = 0; j < s.length; j++) if (buf[i + j] !== s[j]) continue outer;
    return i;
  }
  return -1;
}

export class PDFDoc {
  constructor(bytes) {
    this.bytes = bytes;
    this.offsets = new Map(); // objnum -> {off, gen}
    this.cache = new Map();
    const sx = lastIndexOf(bytes, 'startxref');
    if (sx < 0) throw new Error('No startxref found');
    const lx = new Lexer(bytes, sx + 9);
    this.startxref = lx.next().v;
    this.trailer = null;
    let off = this.startxref;
    const seen = new Set();
    while (off != null && !seen.has(off)) {
      seen.add(off);
      const tl = new Lexer(bytes, off);
      const t = tl.next();
      if (!t || t.k !== 'op' || t.v !== 'xref') throw new Error('Unsupported PDF: compressed cross-reference stream');
      for (;;) {
        const a = tl.next();
        if (a.k === 'op' && a.v === 'trailer') break;
        const count = tl.next().v;
        for (let i = 0; i < count; i++) {
          const o = tl.next().v, g = tl.next().v, f = tl.next().v;
          const num = a.v + i;
          if (f === 'n' && !this.offsets.has(num)) this.offsets.set(num, { off: o, gen: g });
          if (f === 'f' && !this.offsets.has(num)) this.offsets.set(num, null);
        }
      }
      const tr = parseValue(tl);
      if (!this.trailer) this.trailer = tr;
      if (tr.has('XRefStm')) throw new Error('Unsupported PDF: hybrid cross-reference');
      off = tr.has('Prev') ? tr.get('Prev') : null;
    }
    let maxN = 0; for (const k of this.offsets.keys()) maxN = Math.max(maxN, k);
    this.size = Math.max(this.trailer.get('Size') || 0, maxN + 1);
  }
  get(num) {
    if (this.cache.has(num)) return this.cache.get(num);
    const ent = this.offsets.get(num);
    if (!ent) return null;
    const lx = new Lexer(this.bytes, ent.off);
    lx.next(); lx.next(); const objKw = lx.next();
    if (!objKw || objKw.v !== 'obj') throw new Error('Bad object ' + num);
    const val = parseValue(lx);
    let obj = { num, gen: ent.gen, dict: val instanceof Map ? val : null, value: val };
    const save = lx.p;
    const t = lx.next();
    if (t && t.k === 'op' && t.v === 'stream') {
      let p = t.e;
      if (this.bytes[p] === 13) p++;
      if (this.bytes[p] === 10) p++;
      let len = this.resolve(val.get('Length'));
      // sanity: confirm endstream follows, else search for it
      const after = dec.decode(this.bytes.subarray(p + len, p + len + 20));
      if (!/^\s*endstream/.test(after)) {
        const idx = indexOf(this.bytes, 'endstream', p);
        len = idx - p;
        while (len > 0 && (this.bytes[p + len - 1] === 10 || this.bytes[p + len - 1] === 13)) len--;
      }
      obj.raw = this.bytes.subarray(p, p + len);
      obj.stream = true;
    } else lx.p = save;
    this.cache.set(num, obj);
    return obj;
  }
  resolve(v) {
    while (v instanceof Ref) { const o = this.get(v.n); v = o ? o.value : null; }
    return v;
  }
  async decoded(obj) {
    if (obj._decoded) return obj._decoded;
    let filt = this.resolve(obj.dict.get('Filter'));
    if (filt instanceof Name) filt = [filt];
    let data = obj.raw;
    for (const f of (filt || [])) {
      if (f.name === 'FlateDecode' || f.name === 'Fl') {
        const parms = this.resolve(obj.dict.get('DecodeParms'));
        if (parms && parms.get && parms.get('Predictor') > 1) throw new Error('Unsupported stream predictor');
        data = await inflate(data);
      } else throw new Error('Unsupported stream filter ' + f.name);
    }
    obj._decoded = data;
    return data;
  }
  firstPage() {
    const root = this.resolve(this.trailer.get('Root'));
    let node = this.resolve(root.get('Pages'));
    let ref = root.get('Pages');
    const inherited = {};
    while (node.get('Type') && node.get('Type').name === 'Pages') {
      if (node.has('Resources')) inherited.Resources = node.get('Resources');
      ref = node.get('Kids')[0];
      node = this.resolve(ref);
    }
    return { dict: node, ref, resources: this.resolve(node.get('Resources') || inherited.Resources) };
  }
}

function indexOf(buf, str, from = 0) {
  const s = enc.encode(str);
  outer: for (let i = from; i <= buf.length - s.length; i++) {
    for (let j = 0; j < s.length; j++) if (buf[i + j] !== s[j]) continue outer;
    return i;
  }
  return -1;
}

// ---------------------------------------------------------------- content streams
const PATH_OPS = new Set(['m', 'l', 'c', 'v', 'y', 'h', 're']);
const FILL_OPS = new Set(['f', 'F', 'f*', 'B', 'B*', 'b', 'b*']);
const STROKE_OPS = new Set(['S', 's']);
const PAINT_OPS = new Set([...FILL_OPS, ...STROKE_OPS, 'n']);

function tokenizeContent(buf) {
  const lx = new Lexer(buf);
  const ops = [];
  let args = [], start = -1;
  const stack = [];
  for (;;) {
    const t = lx.next();
    if (!t) break;
    if (start < 0) start = t.s;
    if (t.k === 'op') {
      if (t.v === 'BI') { // inline image: skip to EI
        let p = indexOf(buf, 'ID', t.e);
        p += 3;
        for (;;) {
          const q = indexOf(buf, 'EI', p);
          if (q < 0) { p = buf.length; break; }
          if (WS[buf[q - 1]] && (q + 2 >= buf.length || WS[buf[q + 2]])) { p = q + 2; break; }
          p = q + 2;
        }
        lx.p = p;
        ops.push({ op: 'BI', args: [], s: start, e: p });
        args = []; start = -1; continue;
      }
      if (t.v === 'true' || t.v === 'false' || t.v === 'null') { args.push(t.v); continue; }
      ops.push({ op: t.v, args, s: start, e: t.e });
      args = []; start = -1;
    } else if (t.k === 'num') args.push(t.v);
    else if (t.k === 'name') args.push({ name: t.v });
    else if (t.k === '[' || t.k === '<<') { lx.p = t.s; parseValue(lx); args.push({ other: true }); }
    else args.push({ other: true });
  }
  return ops;
}

const mul = (a, b) => [a[0]*b[0]+a[1]*b[2], a[0]*b[1]+a[1]*b[3], a[2]*b[0]+a[3]*b[2], a[2]*b[1]+a[3]*b[3], a[4]*b[0]+a[5]*b[2]+b[4], a[4]*b[1]+a[5]*b[3]+b[5]];
const tp = (m, x, y) => [m[0]*x+m[2]*y+m[4], m[1]*x+m[3]*y+m[5]];

function bez(p0, p1, p2, p3, n = 8) {
  const out = [];
  for (let k = 1; k <= n; k++) {
    const t = k / n, u = 1 - t;
    out.push([u*u*u*p0[0]+3*u*u*t*p1[0]+3*u*t*t*p2[0]+t*t*t*p3[0], u*u*u*p0[1]+3*u*u*t*p1[1]+3*u*t*t*p2[1]+t*t*t*p3[1]]);
  }
  return out;
}

// Extract painted shapes (in the stream's own coordinate space) + form XObject calls.
function extractShapes(ops) {
  const shapes = [], xobjs = [];
  const stack = [];
  let m = [1, 0, 0, 1, 0, 0], fill = null, cs = null, stroke = null, scs = null, lw = 1;
  let polys = [], cur = null, nsub = 0, npts = 0, clip = false, pathStart = -1;
  // raw byte ranges of the state ops in effect (colours, line style, gs): lets a shape be redrawn elsewhere
  let raw = { cs: null, fc: null, CS: null, sc: null, st: {}, gs: [] };
  const rawCopy = r => ({ cs: r.cs, fc: r.fc, CS: r.CS, sc: r.sc, st: { ...r.st }, gs: [...r.gs] });
  let bb = null;
  const add = p => { npts++; if (!bb) bb = [p[0], p[1], p[0], p[1]]; else { if (p[0] < bb[0]) bb[0] = p[0]; if (p[1] < bb[1]) bb[1] = p[1]; if (p[0] > bb[2]) bb[2] = p[0]; if (p[1] > bb[3]) bb[3] = p[1]; } };
  const reset = () => { polys = []; cur = null; nsub = 0; npts = 0; clip = false; pathStart = -1; bb = null; };
  ops.forEach((o, i) => {
    const a = o.args;
    switch (o.op) {
      case 'q': stack.push([m, fill, cs, stroke, scs, lw, rawCopy(raw)]); break;
      case 'Q': if (stack.length) [m, fill, cs, stroke, scs, lw, raw] = stack.pop(); break;
      case 'w': if (typeof a[0] === 'number') lw = a[0]; raw.st.w = [o.s, o.e]; break;
      case 'j': case 'J': case 'M': case 'd': case 'ri': case 'i': raw.st[o.op] = [o.s, o.e]; break;
      case 'gs': raw.gs.push([o.s, o.e]); break;
      case 'CS': scs = a[0] && a[0].name; raw.CS = [o.s, o.e]; break;
      case 'SC': case 'SCN': case 'RG': case 'G': case 'K':
        stroke = o.op.toLowerCase() + '|' + scs + '|' + a.map(x => typeof x === 'number' ? x.toFixed(4) : (x.name || '?')).join(','); raw.sc = [o.s, o.e]; break;
      case 'cm': if (a.length === 6) m = mul(a, m); break;
      case 'cs': cs = a[0] && a[0].name; raw.cs = [o.s, o.e]; break;
      case 'sc': case 'scn': case 'rg': case 'g': case 'k':
        fill = o.op + '|' + cs + '|' + a.map(x => typeof x === 'number' ? x.toFixed(4) : (x.name || '?')).join(','); raw.fc = [o.s, o.e]; break;
      case 'm': {
        if (pathStart < 0) pathStart = i;
        const p = tp(m, a[0], a[1]); add(p); nsub++; cur = [p]; polys.push(cur); break;
      }
      case 'l': { if (pathStart < 0) pathStart = i; const p = tp(m, a[0], a[1]); add(p); if (cur) cur.push(p); break; }
      case 'c': case 'v': case 'y': {
        if (pathStart < 0) pathStart = i;
        const pts = []; for (let k = 0; k + 1 < a.length; k += 2) pts.push(tp(m, a[k], a[k + 1]));
        pts.forEach(add);
        if (cur) {
          const p0 = cur[cur.length - 1];
          let c1, c2, p3;
          if (o.op === 'c') [c1, c2, p3] = pts; else if (o.op === 'v') { c1 = p0; [c2, p3] = pts; } else { [c1, p3] = pts; c2 = p3; }
          cur.push(...bez(p0, c1, c2, p3));
        }
        break;
      }
      case 'h': if (pathStart < 0) pathStart = i; break;
      case 're': {
        if (pathStart < 0) pathStart = i;
        const [x, y, w, h] = a;
        const q4 = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(p => tp(m, p[0], p[1]));
        q4.forEach(add); nsub++; polys.push(q4); cur = null; break;
      }
      case 'W': case 'W*': clip = true; break;
      case 'Do': xobjs.push({ i, name: a[0] && a[0].name, m, s: o.s, e: o.e, raw: rawCopy(raw) }); break;
      default:
        if (PAINT_OPS.has(o.op)) {
          if (bb) shapes.push({ idx: i, op: o.op, clip, fill, stroke, lwPt: lw * Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])), nsub, npts, bbox: bb, polys, rangeStart: ops[pathStart].s, rangeEnd: o.e, evenOdd: o.op.endsWith('*'), m, raw: rawCopy(raw), isRect: ops[pathStart].op === 're' && nsub === 1 });
          reset();
        }
    }
  });
  return { shapes, xobjs };
}

// ---------------------------------------------------------------- text-run detection
const H = s => s.bbox[3] - s.bbox[1];
const W = s => s.bbox[2] - s.bbox[0];

function sameLine(ref, s, line) {
  const h = Math.max(H(ref), H(s)), tol = 0.04 * h;
  const aligned = Math.abs(ref.bbox[1] - s.bbox[1]) < tol || Math.abs(ref.bbox[3] - s.bbox[3]) < tol;
  if (!aligned) return false;
  const r = H(s) / Math.max(H(ref), 1e-6);
  if (!(r > 0.45 && r < 2.2)) return false;
  for (const t of line) {
    const ox = Math.min(t.bbox[2], s.bbox[2]) - Math.max(t.bbox[0], s.bbox[0]);
    // script letters overlap their neighbours; block letters don't. Allow up to 60%.
    if (ox > 0.6 * Math.min(W(t), W(s))) return false;
  }
  const lx0 = Math.min(...line.map(t => t.bbox[0])), lx1 = Math.max(...line.map(t => t.bbox[2]));
  const gap = Math.max(lx0 - s.bbox[2], s.bbox[0] - lx1, 0);
  return gap < 1.5 * h;
}

function findRuns(shapes) {
  const fills = shapes.filter(s => FILL_OPS.has(s.op) && !s.clip);
  const groups = []; let cur = [];
  // a shape repeating one already in the group starts a new group: double outlines are drawn as
  // a copy of the letters (with the wide outer stroke) followed by the letters again
  const dup = (a, b) => a.nsub === b.nsub && Math.max(...[0, 1, 2, 3].map(k => Math.abs(a.bbox[k] - b.bbox[k]))) < 0.03 * Math.max(H(a), 1e-6);
  for (const s of fills) {
    if (cur.length && s.fill === cur[cur.length - 1].fill && !cur.some(c => dup(c, s))) cur.push(s);
    else { if (cur.length) groups.push(cur); cur = [s]; }
  }
  if (cur.length) groups.push(cur);
  const runs = [];
  for (let g of groups) {
    // keep plain rectangles: letters like I, l and 1 are often 4-point boxes
    g = g.filter(s => s.npts >= 4);
    if (g.length > 400) continue; // dense artwork (pattern/texture), not lettering
    const used = new Set();
    const lines = [];
    for (let a = 0; a < g.length; a++) {
      if (used.has(a)) continue;
      const line = [a];
      let grew = true;
      while (grew) {
        grew = false;
        for (let b = a + 1; b < g.length; b++) {
          if (used.has(b) || line.includes(b)) continue;
          if (sameLine(g[line[0]], g[b], line.map(k => g[k]))) { line.push(b); grew = true; }
        }
      }
      line.forEach(k => used.add(k));
      lines.push(line.map(k => g[k]));
    }
    runs.push(...mergeWordParts(lines));
  }
  return runs;
}

// Join pieces of one word that the baseline rule split apart: descenders and
// ascenders in script ("g" in Wright), and word halves split by heavy overlap.
function mergeWordParts(lines) {
  const box = l => unionBox(l);
  let changed = true;
  while (changed) {
    changed = false;
    lines.sort((a, b) => b.length - a.length);
    outer: for (let i = 0; i < lines.length; i++) {
      const A = lines[i]; if (A.length < 2) continue;
      const a = box(A), ha = a[3] - a[1];
      for (let j = 0; j < lines.length; j++) {
        if (i === j) continue;
        const B = lines[j], b = box(B), hb = b[3] - b[1];
        if (hb > 2.5 * ha || hb < 0.15 * ha) continue;
        const vov = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
        if (vov < 0.5 * Math.min(ha, hb)) continue;           // must share most of the line band
        const gap = Math.max(a[0] - b[2], b[0] - a[2], 0);
        if (gap > 0.5 * ha) continue;                            // and sit right next to / inside it
        // drawn in sequence with the word (vendors draw a word's letters together)
        const ia = A.map(s => s.idx), ib = B.map(s => s.idx);
        const lo = Math.min(...ia), hi = Math.max(...ia);
        if (!ib.every(x => x > lo - 200 && x < hi + 200)) continue;
        lines[i] = [...A, ...B].sort((p, q) => p.idx - q.idx);
        lines.splice(j, 1);
        changed = true;
        break outer;
      }
    }
  }
  return lines;
}

function unionBox(list) {
  return [Math.min(...list.map(s => s.bbox[0])), Math.min(...list.map(s => s.bbox[1])),
          Math.max(...list.map(s => s.bbox[2])), Math.max(...list.map(s => s.bbox[3]))];
}

// The outline drawn under the lettering. Two ways vendors draw it:
//  - one stroke path for the whole word/number (subpaths = all the glyphs' subpaths), or
//  - one stroke path per glyph (e.g. the "1" and the "2" of a 12 each outlined on their own).
// Returns a list of stroke shapes (empty when there's no outline).
function findOutlines(run, shapes) {
  const h = Math.max(...run.map(H));
  const first = Math.min(...run.map(s => s.idx)), last = Math.max(...run.map(s => s.idx));
  const totalSub = run.reduce((a, s) => a + s.nsub, 0);
  const ux = unionBox(run);
  let whole = null;
  for (const s of shapes) {
    if (STROKE_OPS.has(s.op) && s.idx < first && first - s.idx < 60) {
      if ([0, 1, 2, 3].every(k => Math.abs(s.bbox[k] - ux[k]) < 0.15 * h) && Math.abs(s.nsub - totalSub) <= 2) whole = s;
    }
  }
  if (whole) return [whole];
  // per glyph: every glyph needs its own matching stroke, near the run in drawing order
  const used = new Set(), per = [];
  for (const g of run) {
    const gh = H(g) || 1;
    let best = null, bestD = Infinity;
    for (const s of shapes) {
      if (!STROKE_OPS.has(s.op) || used.has(s.idx) || s.idx < first - 60 * run.length || s.idx > last + 60) continue;
      if (s.nsub < g.nsub || s.nsub > g.nsub + 2) continue;
      const d = Math.max(...[0, 1, 2, 3].map(k => Math.abs(s.bbox[k] - g.bbox[k])));
      if (d < 0.15 * gh && d < bestD) { best = s; bestD = d; }
    }
    if (!best) return chunkedOutlines(run, shapes);
    used.add(best.idx); per.push(best);
  }
  return per;
}

// Outline in chunks: a few strokes, each around a stretch of neighbouring letters (e.g. one
// around "W" and one around "AXPOOL"). Every letter must sit inside exactly one stroke, each
// stroke must fit its letters, and all share one color and weight.
function chunkedOutlines(run, shapes) {
  if (run.length < 3) return [];
  const h = Math.max(...run.map(H)) || 1, tol = 0.15 * h;
  const first = Math.min(...run.map(s => s.idx));
  const pool = shapes.filter(s => STROKE_OPS.has(s.op) && !s.clip && s.idx < first && first - s.idx < 60 * run.length);
  const inside = (g, s) => g.bbox[0] >= s.bbox[0] - tol && g.bbox[1] >= s.bbox[1] - tol && g.bbox[2] <= s.bbox[2] + tol && g.bbox[3] <= s.bbox[3] + tol;
  const groups = new Map();
  for (const g of run) {
    const hits = pool.filter(s => inside(g, s));
    if (!hits.length) return [];
    // the tightest stroke around this letter (the closest one before the letters if tied)
    hits.sort((a, b) => ((a.bbox[2] - a.bbox[0]) - (b.bbox[2] - b.bbox[0])) || (b.idx - a.idx));
    const s = hits[0];
    if (!groups.has(s)) groups.set(s, []);
    groups.get(s).push(g);
  }
  const strokes = [...groups.keys()];
  if (strokes.length < 2 || strokes.length >= run.length) return [];
  for (const [s, gs] of groups) {
    const ub = unionBox(gs), sub = gs.reduce((a, g) => a + g.nsub, 0);
    if (![0, 1, 2, 3].every(k => Math.abs(s.bbox[k] - ub[k]) < tol) || Math.abs(s.nsub - sub) > 2) return [];
    if (s.stroke !== strokes[0].stroke || Math.abs(s.lwPt - strokes[0].lwPt) > 0.01 * strokes[0].lwPt + 1e-6) return [];
  }
  return strokes.sort((a, b) => a.idx - b.idx);
}

// Outline drawn as a filled shape behind the letters (an offset ring, either one per letter or one
// around the whole word), in another color. Its edge sits the same distance m beyond the letters on
// every side, which is what a stroke of 2m centred on the letters shows. Returns
// { shapes, width (stream units), color } or null. Small pieces of the same color inside it drawn
// just before (gaps the ring encloses between letters) go with it.
function findFillOutline(run, shapes) {
  const h = Math.max(...run.map(H)) || 1;
  const first = Math.min(...run.map(s => s.idx));
  const cand = shapes.filter(s => FILL_OPS.has(s.op) && !s.clip && s.idx < first && first - s.idx < 200 && s.fill !== run[0].fill);
  const margins = (o, b) => [b[0] - o.bbox[0], b[1] - o.bbox[1], o.bbox[2] - b[2], o.bbox[3] - b[3]];
  const even = ms => {
    const m = ms.reduce((a, b) => a + b, 0) / 4;
    return m > 0.02 * h && m < 0.3 * h && ms.every(x => Math.abs(x - m) < Math.max(0.3 * m, 0.01 * h)) ? m : null;
  };
  let shapesOut = null, m = null;
  const ux = unionBox(run);
  for (const o of cand) {
    const mm = even(margins(o, ux));
    if (mm != null && (!shapesOut || o.idx > shapesOut[0].idx)) { shapesOut = [o]; m = mm; }
  }
  if (!shapesOut && run.length > 1) {
    const used = new Set(), per = [], ms = [];
    for (const g of run) {
      let best = null, bm = null;
      for (const o of cand) {
        if (used.has(o.idx) || (per.length && o.fill !== per[0].fill)) continue;
        const mm = even(margins(o, g.bbox));
        if (mm != null && (!best || o.idx > best.idx)) { best = o; bm = mm; }
      }
      if (!best) { per.length = 0; break; }
      used.add(best.idx); per.push(best); ms.push(bm);
    }
    if (per.length) {
      const avg = ms.reduce((a, b) => a + b, 0) / ms.length;
      if (ms.every(x => Math.abs(x - avg) < 0.25 * avg)) { shapesOut = per; m = avg; }
    }
  }
  if (!shapesOut) return null;
  const color = shapesOut[0].fill, ob = unionBox(shapesOut), area = (ob[2] - ob[0]) * (ob[3] - ob[1]);
  const inside = cand.filter(s => !shapesOut.includes(s) && s.fill === color &&
    s.bbox[0] >= ob[0] && s.bbox[1] >= ob[1] && s.bbox[2] <= ob[2] && s.bbox[3] <= ob[3] &&
    (s.bbox[2] - s.bbox[0]) * (s.bbox[3] - s.bbox[1]) < 0.2 * area);
  return { shapes: [...shapesOut, ...inside], width: 2 * m, color };
}

// Double outline: a second, wider stroke of the same letter shapes drawn before the visible
// outline, in another color (the vendor draws it with a hidden copy of the letters). Returns
// { strokes, extra } - extra = every shape of that underlay (to delete with the letters) - or null.
function findSecondOutline(run, outlines, shapes) {
  if (!outlines.length) return null;
  const h = Math.max(...run.map(H)) || 1;
  const near = (a, b, tol) => Math.max(...[0, 1, 2, 3].map(k => Math.abs(a.bbox[k] - b.bbox[k]))) < tol;
  const used = new Set(), strokes = [];
  for (const o of outlines) {
    let best = null;
    for (const s of shapes) {
      if (!STROKE_OPS.has(s.op) || used.has(s.idx) || s.idx >= o.idx || o.idx - s.idx > 150) continue;
      if (Math.abs(s.nsub - o.nsub) > 2 || !near(s, o, 0.1 * h)) continue;
      if (!(s.lwPt > o.lwPt * 1.15) || s.stroke === o.stroke) continue;
      if (!best || s.idx > best.idx) best = s;                 // the closest one before it
    }
    if (!best) return null;
    used.add(best.idx); strokes.push(best);
  }
  const from = Math.min(...strokes.map(s => s.idx)), to = Math.min(...outlines.map(s => s.idx));
  const glyphIds = new Set(run.map(g => g.idx));
  const copies = shapes.filter(s => FILL_OPS.has(s.op) && !s.clip && !glyphIds.has(s.idx) && s.idx > from && s.idx < to &&
    run.some(g => g.nsub === s.nsub && near(s, g, 0.1 * h)));
  return { strokes, extra: [...strokes, ...copies] };
}

// Arched lettering: letters whose centres sit on a circle arc, each turned to follow it.
// Returns null for straight text, or (page points, y up):
//   { cx, cy, r (centre-to-letter-middle radius), u (unit vector from the centre to the arch top),
//     letterH (one letter's height, measured along the radius), spanDeg, apexBox (the letter
//     box at the top of the arch - where the name's height and gap are measured) }
function fitArch(run, ctm) {
  if (run.length < 3) return null;
  const gl = run.map(g => {
    const pts = g.polys.flat().map(p => tp(ctm, p[0], p[1]));
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    return { pts, c: [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2] };
  });
  // least-squares circle through the letter centres
  const n = gl.length; let mx = 0, my = 0;
  for (const g of gl) { mx += g.c[0] / n; my += g.c[1] / n; }
  let suu = 0, svv = 0, suv = 0, e = 0, f = 0;
  for (const g of gl) { const u = g.c[0] - mx, v = g.c[1] - my; suu += u * u; svv += v * v; suv += u * v; e += (u * u * u + u * v * v) / 2; f += (v * v * v + v * u * u) / 2; }
  const det = suu * svv - suv * suv;
  if (!(Math.abs(det) > 1e-9)) return null;
  const uc = (e * svv - suv * f) / det, vc = (suu * f - suv * e) / det;
  const cx = uc + mx, cy = vc + my, r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n);
  if (!isFinite(r)) return null;
  // measure each letter along the radius (height) and across it (width)
  const per = gl.map(g => {
    const a = Math.atan2(g.c[1] - cy, g.c[0] - cx), ur = [Math.cos(a), Math.sin(a)];
    const rs = g.pts.map(p => (p[0] - cx) * ur[0] + (p[1] - cy) * ur[1]);
    const ts = g.pts.map(p => -(p[0] - cx) * ur[1] + (p[1] - cy) * ur[0]);
    const ys = g.pts.map(p => p[1]);
    return { a, h: Math.max(...rs) - Math.min(...rs), w: Math.max(...ts) - Math.min(...ts), d: Math.hypot(g.c[0] - cx, g.c[1] - cy), boxH: Math.max(...ys) - Math.min(...ys) };
  });
  const hs = per.map(q => q.h).sort((a, b) => a - b), letterH = hs[Math.floor(hs.length / 2)];
  const resid = Math.max(...per.map(q => Math.abs(q.d - r)));
  const first = gl[0].c, last = gl[n - 1].c, chord = Math.hypot(last[0] - first[0], last[1] - first[1]);
  if (!(r > chord / 2)) return null;
  const sagitta = r - Math.sqrt(r * r - chord * chord / 4);
  // the arch top: direction from the centre to the middle of the letters
  let sx = 0, sy = 0; for (const q of per) { sx += Math.cos(q.a); sy += Math.sin(q.a); }
  const ul = Math.hypot(sx, sy), u = [sx / ul, sy / ul];
  const spanDeg = Math.abs(Math.atan2(Math.sin(per[n - 1].a - per[0].a), Math.cos(per[n - 1].a - per[0].a))) * 180 / Math.PI;
  // a real arch: clearly curved, letters right on the circle, arch top pointing up or down the page
  // turned letters stand taller in an upright box than along their own radius; straight letters
  // with uneven heights can fit a circle too, but aren't turned
  const ends = [per[0], per[n - 1]], turn = ends.reduce((t, q) => t + (q.boxH - q.h), 0) / 2;
  if (typeof process !== 'undefined' && process.env && process.env.ARCHDBG) console.log('arch?', { n, r: r / 72, sag: sagitta / letterH, resid: resid / letterH, u, spanDeg, turn: turn / letterH });
  if (sagitta < 0.08 * letterH || resid > 0.06 * letterH || Math.abs(u[1]) < 0.9 || spanDeg > 150 || turn < 0.04 * letterH) return null;
  const ax = cx + u[0] * r, ay = cy + u[1] * r;
  const mid = per.reduce((b, q) => Math.abs(Math.atan2(Math.sin(q.a - Math.atan2(u[1], u[0])), Math.cos(q.a - Math.atan2(u[1], u[0])))) <
    Math.abs(Math.atan2(Math.sin(b.a - Math.atan2(u[1], u[0])), Math.cos(b.a - Math.atan2(u[1], u[0])))) ? q : b);
  return {
    cx, cy, r, u, letterH, spanDeg: +spanDeg.toFixed(1),
    apexBox: [ax - mid.w / 2, ay - letterH / 2, ax + mid.w / 2, ay + letterH / 2],
  };
}

function isolated(run, shapes) {
  const ids = new Set(run.map(s => s.idx));
  const ux = unionBox(run);
  const first = Math.min(...run.map(s => s.idx));
  for (const s of shapes) {
    if (ids.has(s.idx) || s.clip || !FILL_OPS.has(s.op) || s.idx < first) continue;
    const b = s.bbox;
    if (b[2] <= ux[0] || b[0] >= ux[2] || b[3] <= ux[1] || b[1] >= ux[3]) continue;
    if (b[0] <= ux[0] && b[1] <= ux[1] && b[2] >= ux[2] && b[3] >= ux[3]) continue;
    return false;
  }
  return true;
}

function fingerprint(run) {
  const ux = unionBox(run), h = ux[3] - ux[1] || 1;
  const q = v => Math.round(v / h * 200);
  return run.length + ':' + run.map(s => [q(s.bbox[0] - ux[0]), q(s.bbox[1] - ux[1]), q(W(s)), q(H(s)), s.nsub, s.npts].join(',')).join(';');
}

// Turn a paint-state string ("op|colorspace|args") into a spot name or CMYK values.
// The CMYK a spot colour stands for (its full-tint alternate), when the file says so plainly.
function spotAlt(doc, space) {
  try {
    const alt = doc.resolve(space[2]);
    if (!alt || alt.name !== 'DeviceCMYK') return null;
    let fn = doc.resolve(space[3]);
    if (fn && fn.dict) fn = fn.dict;
    if (!fn || typeof fn.get !== 'function' || doc.resolve(fn.get('FunctionType')) !== 2) return null;
    const c1 = doc.resolve(fn.get('C1'));
    if (!Array.isArray(c1) || c1.length !== 4) return null;
    return c1.map(v => Math.round(doc.resolve(v) * 10000) / 100);
  } catch (e) { return null; }
}

function resolveColor(doc, res, str) {
  if (!str) return null;
  const [op, cs, argStr] = str.split('|');
  const args = argStr.split(',');
  const nums = args.map(Number);
  if (op === 'k') return { kind: 'cmyk', v: nums.map(v => Math.round(v * 10000) / 100) };
  if (op === 'g') return { kind: 'cmyk', v: [0, 0, 0, Math.round((1 - nums[0]) * 10000) / 100] };
  if (op === 'rg') return { kind: 'rgb', v: nums };
  if ((op === 'sc' || op === 'scn') && cs && cs !== 'null') {
    const csd = res && doc.resolve(res.get('ColorSpace'));
    let space = csd && doc.resolve(csd.get(cs));
    if (space instanceof Name) space = { name: space.name };
    if (Array.isArray(space)) {
      const fam = doc.resolve(space[0]);
      if (fam && fam.name === 'Separation') {
        const nm = doc.resolve(space[1]);
        const alt = spotAlt(doc, space);
        if (alt && nm) (doc._spots || (doc._spots = {}))[nm.name] = alt;   // the file's own swatch values
        return { kind: 'spot', name: nm && nm.name, tint: nums[0], alt };
      }
      if (fam && fam.name === 'DeviceCMYK') return { kind: 'cmyk', v: nums.map(v => Math.round(v * 10000) / 100) };
      if (fam && fam.name === 'ICCBased') {
        const icc = doc.get(space[1].n);
        const n = icc && doc.resolve(icc.dict.get('N'));
        if (n === 4) return { kind: 'cmyk', v: nums.map(v => Math.round(v * 10000) / 100) };
        if (n === 3) return { kind: 'rgb', v: nums };
      }
    } else if (space && space.name === 'DeviceCMYK') return { kind: 'cmyk', v: nums.map(v => Math.round(v * 10000) / 100) };
  }
  return null;
}

// Analyse a PDF; returns candidates needing OCR. Throws on unsupported structure.
export async function analyzePDF(bytes) {
  const doc = new PDFDoc(bytes);
  const page = doc.firstPage();
  const mb = doc.resolve(page.dict.get('MediaBox')).map(v => doc.resolve(v));
  const streams = new Map(); // objnum -> {obj, decoded}
  const candidates = [];
  const seen = new Set();
  const summaries = new Map(); // form objnum -> what it draws, in its own space (see summarize)
  const logos = [];            // placed-art logos (see below)

  async function visit(streamObjs, res, chain, ctm, isPage, anc = []) {
    for (const obj of streamObjs) {
      if (seen.has(obj.num)) continue;
      seen.add(obj.num);
      const data = await doc.decoded(obj);
      const ops = tokenizeContent(data);
      const { shapes, xobjs } = extractShapes(ops);
      streams.set(obj.num, { obj, data, ops, shapes, chain, ctm, res, anc, xobjs });
      const sc = Math.hypot(ctm[0], ctm[1]);
      for (const run0 of findRuns(shapes)) {
        const wordShape = run0.length === 1 && W(run0[0]) / Math.max(H(run0[0]), 1e-6) >= 1.6; // script word drawn as one shape
        const allSimple = run0.every(s => s.nsub <= 4) || (wordShape && run0[0].nsub <= 60);
        if (!allSimple) continue;
        let outlines = findOutlines(run0, shapes);
        const fillOl = outlines.length ? null : findFillOutline(run0, shapes);
        if (fillOl) outlines = fillOl.shapes;
        const outline = outlines[0] || null;
        const second = fillOl ? null : findSecondOutline(run0, outlines, shapes);
        const h = Math.max(...run0.map(H));
        const hIn = h * sc / 72;
        const n = run0.length;
        const plausible = n >= 3 || (n >= 2 && h > 20) || outline || (n === 1 && hIn >= 1.0) || (wordShape && hIn >= 0.5);
        if (!plausible) continue;
        if (hIn < 0.2 || hIn > 15) continue; // nothing on a jersey is lettering taller than 15 in
        if (!isolated(run0, shapes)) continue;
        const run = [...run0].sort((a, b) => a.bbox[0] - b.bbox[0]);
        const extra = second ? second.extra : [];
        const boxes = [...run, ...outlines, ...extra].map(s => {
          const p1 = tp(ctm, s.bbox[0], s.bbox[1]), p2 = tp(ctm, s.bbox[2], s.bbox[3]);
          return [Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.max(p1[0], p2[0]), Math.max(p1[1], p2[1])];
        });
        candidates.push({
          id: candidates.length, objNum: obj.num, chain, topLevel: chain.split('/').length <= 2, wordShape,
          glyphs: run, outline, outlines, heightIn: +hIn.toFixed(2), n,
          pageBox: [Math.min(...boxes.map(b => b[0])), Math.min(...boxes.map(b => b[1])), Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3]))],
          marginPt: h * sc * 0.15,
          fp: fingerprint(run),
          // for live-text replacement: visible box = glyph fills + half the outline stroke
          glyphBox: (() => { const gb = boxes.slice(0, run.length); return [Math.min(...gb.map(b => b[0])), Math.min(...gb.map(b => b[1])), Math.max(...gb.map(b => b[2])), Math.max(...gb.map(b => b[3]))]; })(),
          strokeWidthPt: fillOl ? fillOl.width * sc : outline ? outline.lwPt * sc : 0,
          fillColor: resolveColor(doc, res, run[0].fill),
          strokeColor: fillOl ? resolveColor(doc, res, fillOl.color) : outline ? resolveColor(doc, res, outline.stroke) : null,
          outlineIsFill: !!fillOl,
          // double outline (outer stroke is centred on the same path, so it shows (w2 - w) / 2 beyond the inner one)
          extra,
          stroke2WidthPt: second ? second.strokes[0].lwPt * sc : 0,
          stroke2Color: second ? resolveColor(doc, res, second.strokes[0].stroke) : null,
          arch: fitArch(run, ctm),
        });
      }
      for (const x of xobjs) {
        if (!x.name || !res) continue;
        const xd = doc.resolve(res.get('XObject'));
        if (!xd) continue;
        const ref = xd.get(x.name);
        if (!(ref instanceof Ref)) continue;
        const xo = doc.get(ref.n);
        if (!xo || !xo.stream) continue;
        const st = doc.resolve(xo.dict.get('Subtype'));
        if (!st || st.name !== 'Form') continue;
        let mm = x.m;
        const mat = doc.resolve(xo.dict.get('Matrix'));
        if (mat) mm = mul(mat.map(v => doc.resolve(v)), x.m);
        const xres = doc.resolve(xo.dict.get('Resources')) || res;
        await visit([xo], xres, chain + '/' + x.name, mul(mm, ctm), false, [...anc, obj.num]);
        x.xoNum = ref.n; x.formM = mat ? mat.map(v => doc.resolve(v)) : null;
      }
      summarize(obj.num);
      if (!isPage) findPlacedArt(obj.num);
    }
  }

  // What a form draws, in its own coordinates (before its /Matrix): painted box, fill count,
  // structure signature, and whether it starts with a rectangle clip around all of it
  // (how the vendor's system wraps every placed piece of artwork).
  function summarize(num) {
    const st = streams.get(num);
    let art = null, nf = 0; const parts = [];
    for (const sh of st.shapes) if (!sh.clip) { art = unionB(art, trueBox(sh)); if (FILL_OPS.has(sh.op)) nf++; parts.push(sh.nsub + '.' + sh.npts); }
    for (const x of st.xobjs) {
      const k = x.xoNum != null && summaries.get(x.xoNum);
      if (!k) continue;
      const km = k.formM ? mul(k.formM, x.m) : x.m;
      if (k.art) art = unionB(art, boxThrough(k.art, km));
      nf += k.nf; parts.push('[' + k.sig + ']');
    }
    const firstPaint = st.shapes.find(sh => !sh.clip);
    const firstClip = st.shapes.find(sh => sh.clip);
    // The vendor wraps each placed piece of art in a rectangle clip the size of the art (its
    // artboard), drawn before anything else. That wrapper is the logo signature. Sometimes the
    // rectangle trims a hair off the art: it's still the wrapper, but then it isn't a no-op,
    // so it is kept when the logo is separated (stripping it would show the trimmed hair).
    let wrapper = false, rectClip = null;
    const xo = st.obj;
    const bbArr = doc.resolve(xo.dict && xo.dict.get('BBox'));
    if (firstClip && firstClip.isRect && (!firstPaint || firstClip.idx < firstPaint.idx) && art) {
      const big = Math.max(art[2] - art[0], art[3] - art[1]);
      const near = (b, tol) => [0, 1, 2, 3].every(i => Math.abs(firstClip.bbox[i] - b[i]) <= tol);
      const bb = bbArr ? bbArr.map(v => doc.resolve(v)) : null;
      wrapper = near(art, 0.03 * big) || (bb && near(bb, 0.03 * big));
      // art boxes follow the curves themselves (not their control points), so a no-op clip must really contain them
      const tol = Math.max(0.5, 0.002 * big);
      if (wrapper && firstClip.bbox[0] <= art[0] + tol && firstClip.bbox[1] <= art[1] + tol && firstClip.bbox[2] >= art[2] - tol && firstClip.bbox[3] >= art[3] - tol)
        rectClip = [firstClip.rangeStart, firstClip.rangeEnd];
    }
    const fm = doc.resolve(xo.dict && xo.dict.get('Matrix'));
    summaries.set(num, { art, nf, sig: nf + ':' + hash(parts.join(',')), wrapper, rectClip, formM: fm ? fm.map(v => doc.resolve(v)) : null });
  }

  // Placed artwork inside a garment panel = a logo: a form wrapped in a rectangle clip around
  // its own artwork, that sits inside the panel it's drawn in and covers at most half of it.
  function findPlacedArt(parentNum) {
    const st = streams.get(parentNum);
    let panel = null;
    for (const sh of st.shapes) if (sh.clip) panel = unionB(panel, boxThrough(sh.bbox, st.ctm));
    if (!panel) return;
    for (const x of st.xobjs) {
      const k = x.xoNum != null && summaries.get(x.xoNum);
      if (!k || !k.wrapper || !k.art || !k.nf) continue;
      const full = mul(k.formM ? mul(k.formM, x.m) : x.m, st.ctm);
      const box = boxThrough(k.art, full);
      const a = areaB(box), inter = areaB(interB(box, panel));
      if (!(a > 0) || inter / a < 0.9 || a > 0.5 * areaB(panel)) continue;
      logos.push({ id: logos.length, kind: 'art', parent: parentNum, xoNum: x.xoNum, name: x.name, doRange: [x.s, x.e],
                   m: mul(x.m, st.ctm), raw: x.raw, res: st.res, rectClip: k.rectClip, box, sig: k.sig, nf: k.nf });
    }
  }

  let contents = page.dict.get('Contents');
  contents = Array.isArray(doc.resolve(contents)) ? doc.resolve(contents) : [contents];
  const cobjs = contents.map(r => doc.get(r.n));
  // A page with several content streams is treated as one top level
  await visit(cobjs, page.resources, 'page', [1, 0, 0, 1, 0, 0], true);
  return { doc, streams, candidates, mediaBox: mb, spots: doc._spots || {}, logos, page };
}

// box of what a shape actually paints (its flattened outline, not the curve control points)
function trueBox(sh) {
  let b = null;
  for (const poly of sh.polys) for (const p of poly) b = b ? [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])] : [p[0], p[1], p[0], p[1]];
  if (!b) return sh.bbox;
  if (STROKE_OPS.has(sh.op) || /^[Bbs]/.test(sh.op)) { const w = sh.lwPt / 2 / Math.max(1e-6, Math.sqrt(Math.abs(sh.m[0] * sh.m[3] - sh.m[1] * sh.m[2]))) * Math.sqrt(Math.abs(sh.m[0] * sh.m[3] - sh.m[1] * sh.m[2])); b = [b[0] - w, b[1] - w, b[2] + w, b[3] + w]; }
  return b;
}
const unionB = (a, b) => !a ? b.slice() : !b ? a : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
const interB = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const areaB = b => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
function boxThrough(b, m) {
  const p = [tp(m, b[0], b[1]), tp(m, b[2], b[1]), tp(m, b[0], b[3]), tp(m, b[2], b[3])];
  return [Math.min(...p.map(q => q[0])), Math.min(...p.map(q => q[1])), Math.max(...p.map(q => q[0])), Math.max(...p.map(q => q[1]))];
}
function hash(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }

// Remove the given candidates (glyph fills + outline strokes). Returns new PDF bytes.
// sep (optional): logos to separate = { art: [logo ids], text: [[candidate ids], ...] }.
// Separated logos are taken out of the panel they were drawn in (and out of its clip) and
// redrawn, unchanged, at the very end of the page: on top of everything, one group each.
export async function buildCleanPDF(analysis, removeIds, sep = null) {
  const { doc, streams, candidates } = analysis;
  const artIds = sep && sep.art ? sep.art : [], textGroups = sep && sep.text ? sep.text.filter(g => g.length) : [];
  const byObj = new Map();
  const del = (num, a, b) => { if (!byObj.has(num)) byObj.set(num, []); byObj.get(num).push([a, b]); };
  for (const id of removeIds) {
    const c = candidates[id];
    for (const s of c.glyphs) del(c.objNum, s.rangeStart, s.rangeEnd);
    for (const o of c.outlines || (c.outline ? [c.outline] : [])) del(c.objNum, o.rangeStart, o.rangeEnd);
    for (const o of c.extra || []) del(c.objNum, o.rangeStart, o.rangeEnd);
  }
  if (!byObj.size && !artIds.length && !textGroups.length) return doc.bytes;

  const parts = [];
  const entries = [];
  let offset = doc.bytes.length;
  const push = s => { const b = typeof s === 'string' ? enc.encode(s) : s; parts.push(b); offset += b.length; };
  push('\n');
  const writeStream = async (num, gen, dict, plain) => {
    const z = await deflate(plain);
    const d = new Map(dict);
    d.set('Length', z.length);
    d.set('Filter', new Name('FlateDecode'));
    d.delete('DecodeParms');
    entries.push([num, gen, offset]);
    push(`${num} ${gen} obj\n${serialize(d)}\nstream\n`);
    push(z);
    push('\nendstream\nendobj\n');
  };
  const cat = chunks => { const t = chunks.reduce((a, c) => a + c.length, 0), out = new Uint8Array(t); let k = 0; for (const c of chunks) { out.set(c, k); k += c.length; } return out; };
  const num6 = m => m.map(v => +v.toFixed(6)).join(' ');
  let nextNum = doc.size;
  let size = doc.size;

  // ---- logos: what to draw on top, and what to take out of the panels
  const page = analysis.page || doc.firstPage();
  const top = [];                       // content for the new last content stream
  const xoAdd = new Map(), gsAdd = new Map();
  const gsName = (st, rng) => {          // "/GS0 gs" in a panel -> a page-level alias
    const m = dec.decode(st.data.subarray(rng[0], rng[1])).match(/\/([^\s\/\[\]<>()]+)\s+gs\s*$/);
    if (!m) return '';
    const eg = st.res && doc.resolve(st.res.get('ExtGState'));
    const v = eg && eg.get(m[1]);
    if (v == null) return '';
    const alias = 'LgGS' + gsAdd.size;
    gsAdd.set(alias, v);
    return `/${alias} gs `;
  };
  for (const id of artIds) {
    const L = analysis.logos[id];
    const st = streams.get(L.parent);
    del(L.parent, L.doRange[0], L.doRange[1]);                       // out of the panel
    if (L.rectClip) del(L.xoNum, L.rectClip[0], L.rectClip[1]);      // its own box-shaped clip does nothing: drop it (kept if it trims the art)
    const alias = 'LgXO' + xoAdd.size;
    const xd = st.res && doc.resolve(st.res.get('XObject'));
    xoAdd.set(alias, xd.get(L.name));
    top.push(`q ${num6(L.m)} cm ${L.raw.gs.map(r => gsName(st, r)).join('')}/${alias} Do Q\n`);
  }
  for (const ids of textGroups) {
    const cs = ids.map(i => candidates[i]);
    const num = cs[0].objNum, st = streams.get(num);
    const shapes = [];
    for (const c of cs) { for (const s of c.glyphs) shapes.push(s); for (const o of c.outlines || (c.outline ? [c.outline] : [])) shapes.push(o); for (const o of c.extra || []) shapes.push(o); }
    const uniq = [...new Map(shapes.map(s => [s.idx, s])).values()].sort((a, b) => a.idx - b.idx);
    const chunks = [];
    let bb = null;
    const raw = r => r ? [st.data.subarray(r[0], r[1]), enc.encode(' ')] : [];
    for (const s of uniq) {
      del(num, s.rangeStart, s.rangeEnd);
      bb = unionB(bb, s.bbox);
      chunks.push(enc.encode(`q ${num6(s.m)} cm `));
      for (const r of s.raw.gs) chunks.push(...raw(r));
      for (const k of ['w', 'j', 'J', 'M', 'd', 'ri', 'i']) chunks.push(...raw(s.raw.st[k]));
      chunks.push(...raw(s.raw.cs), ...raw(s.raw.fc), ...raw(s.raw.CS), ...raw(s.raw.sc));
      // the path itself, in the coordinates the cm above sets up (undo m: the path bytes are in pre-cm units)
      chunks.push(st.data.subarray(s.rangeStart, s.rangeEnd), enc.encode(' Q\n'));
    }
    const pad = textLogoGeom(analysis, ids).pad;
    const srcDict = st.obj.dict && st.obj.dict.get('Resources');
    const resRef = srcDict != null ? srcDict : (page.dict.get('Resources') || page.resources);
    const d = new Map([['Type', new Name('XObject')], ['Subtype', new Name('Form')],
      ['BBox', [bb[0] - pad, bb[1] - pad, bb[2] + pad, bb[3] + pad].map(v => +v.toFixed(3))],
      ['Matrix', st.ctm.map(v => +v.toFixed(6))], ['Resources', resRef]]);
    // shape bboxes are in the stream's coordinates after its cm's; the path bytes are in the
    // coordinates before them, so each path is wrapped in its own "m cm" above.
    const n = nextNum++;
    await writeStream(n, 0, d, cat(chunks));
    const alias = 'LgXO' + xoAdd.size;
    xoAdd.set(alias, new Ref(n, 0));
    top.push(`q /${alias} Do Q\n`);
  }

  // ---- rewrite the streams that lost something
  for (const [num, ranges] of [...byObj].sort((a, b) => a[0] - b[0])) {
    const st = streams.get(num);
    ranges.sort((a, b) => a[0] - b[0]);
    const chunks = []; let p = 0;
    for (const [s, e] of ranges) { if (s < p) continue; chunks.push(st.data.subarray(p, s)); chunks.push(enc.encode('\n')); p = e; }
    chunks.push(st.data.subarray(p));
    await writeStream(num, st.obj.gen, st.obj.dict, cat(chunks));
  }

  // ---- page: original content wrapped in q..Q (so nothing it leaves set leaks), then the logos
  if (top.length) {
    const qNum = nextNum++, topNum = nextNum++;
    await writeStream(qNum, 0, new Map(), enc.encode('q\n'));
    await writeStream(topNum, 0, new Map(), enc.encode('\nQ\n' + top.join('')));
    const pageNum = page.ref.n, pageObj = doc.get(pageNum);
    const pd = new Map(page.dict);
    const oldC = pd.get('Contents');
    const oldList = Array.isArray(doc.resolve(oldC)) ? doc.resolve(oldC) : [oldC];
    pd.set('Contents', [new Ref(qNum, 0), ...oldList, new Ref(topNum, 0)]);
    const res = new Map(page.resources || []);
    const xo = new Map(doc.resolve(res.get('XObject')) || []); for (const [k, v] of xoAdd) xo.set(k, v); res.set('XObject', xo);
    if (gsAdd.size) { const eg = new Map(doc.resolve(res.get('ExtGState')) || []); for (const [k, v] of gsAdd) eg.set(k, v); res.set('ExtGState', eg); }
    pd.set('Resources', res);
    entries.push([pageNum, pageObj.gen, offset]);
    push(`${pageNum} ${pageObj.gen} obj\n${serialize(pd)}\nendobj\n`);
  }
  size = Math.max(size, nextNum);

  const xrefOff = offset;
  let x = 'xref\n';
  entries.sort((a, b) => a[0] - b[0]);
  for (const [num, gen, off] of entries) x += `${num} 1\n${String(off).padStart(10, '0')} ${String(gen).padStart(5, '0')} n \n`;
  const tr = new Map();
  for (const key of ['Root', 'Info', 'ID', 'Encrypt']) if (doc.trailer.has(key)) tr.set(key, doc.trailer.get(key));
  tr.set('Size', size);
  tr.set('Prev', doc.startxref);
  x += `trailer\n${serialize(tr)}\nstartxref\n${xrefOff}\n%%EOF\n`;
  push(x);
  const out = new Uint8Array(offset);
  out.set(doc.bytes, 0);
  let q = doc.bytes.length;
  for (const b of parts) { out.set(b, q); q += b.length; }
  return out;
}

// ---------------------------------------------------------------- classification
export const PLACEHOLDERS = ['NAME', 'PLAYER', 'PLAYERNAME', '00'];

export function normalizeText(t) {
  let s = (t || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  // OCR often reads 0 as O in number-only runs
  if (/^[0O]+$/.test(s)) s = s.replace(/O/g, '0');
  return s;
}

export function isPlaceholder(norm, n) {
  if (norm.length !== n) return false;
  // NAME / PLAYER, or a 1–2 digit jersey number (00, 26, 7 …)
  return PLACEHOLDERS.includes(norm) || /^\d{1,2}$/.test(norm);
}

// The vendor's info box and cut labels ("NEW", "SLVB125G-Small", "58" x 21.45"",
// "WEARER'S RIGHT SLEEVE") are never removed and never listed.
export function isVendorLabel(norm) {
  return /^NEW$/.test(norm) || /^SL[A-Z]{2}\d{3}/.test(norm) || /^\d+X\d+/.test(norm) || /SLEEVE$/.test(norm) || /^WEARER/.test(norm);
}

// ---------------------------------------------------------------- colour map (reference swatch)
// Draws the page at ppi pixels per inch with one flat "ID colour" per fill colour, honouring
// clips, so each pixel says which colour is visible there. Returns per-colour pixel counts
// (= visible area inside the garments) and an occupancy grid for finding empty space.
// makeCanvas(w, h) must return a 2D canvas (browser only).
export function colourMap(analysis, ppi, makeCanvas) {
  const { doc, mediaBox: mb } = analysis;
  const W = Math.max(1, Math.round((mb[2] - mb[0]) / 72 * ppi)), Hh = Math.max(1, Math.round((mb[3] - mb[1]) / 72 * ppi));
  const cv = makeCanvas(W, Hh);
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const k = ppi / 72;
  const base = [k, 0, 0, -k, -mb[0] * k, mb[3] * k];
  const keys = [], keyIdx = new Map(), info = [];
  const idOf = (key, c) => { if (!keyIdx.has(key)) { keyIdx.set(key, keys.length); keys.push(key); info.push(c); } return keyIdx.get(key); };
  const css = i => `rgb(${1 + (i % 250)},${1 + Math.floor(i / 250)},77)`;
  const keyFor = (res, str) => {
    const c = resolveColor(doc, res, str);
    if (!c) return idOf('other', null);
    if (c.kind === 'spot') return idOf(c.tint >= 0.999 ? 'spot:' + c.name : `spot:${c.name}@${c.tint.toFixed(2)}`, c);
    return idOf(c.kind + ':' + c.v.map(v => Math.round(v * 100) / 100).join('/'), c);
  };
  const other = idOf('other', null);
  const seen = new Set();
  function run(obj, res, ctm, depth) {
    if (depth > 30) return;
    const st = analysis.streams.get(obj.num);
    const ops = st ? st.ops : null;
    if (!ops) return;
    let path = new Path2D(), pending = null, lw = 1, fill = null, cs = null, stroke = null, scs = null, cur = ctm;
    const stack = [];
    const T = m => ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    T(cur);
    for (const o of ops) {
      const a = o.args;
      switch (o.op) {
        case 'q': ctx.save(); stack.push([cur, lw, fill, cs, stroke, scs]); break;
        case 'Q': if (stack.length) { ctx.restore(); [cur, lw, fill, cs, stroke, scs] = stack.pop(); T(cur); } break;
        case 'cm': if (a.length === 6) { cur = mul(a, cur); T(cur); } break;
        case 'w': if (typeof a[0] === 'number') lw = a[0]; break;
        case 'cs': cs = a[0] && a[0].name; break;
        case 'CS': scs = a[0] && a[0].name; break;
        case 'sc': case 'scn': case 'rg': case 'g': case 'k':
          fill = o.op + '|' + cs + '|' + a.map(x => typeof x === 'number' ? x.toFixed(4) : (x.name || '?')).join(','); break;
        case 'SC': case 'SCN': case 'RG': case 'G': case 'K':
          stroke = o.op.toLowerCase() + '|' + scs + '|' + a.map(x => typeof x === 'number' ? x.toFixed(4) : (x.name || '?')).join(','); break;
        case 'm': path.moveTo(a[0], a[1]); break;
        case 'l': path.lineTo(a[0], a[1]); break;
        case 'c': path.bezierCurveTo(a[0], a[1], a[2], a[3], a[4], a[5]); break;
        case 'v': { path.bezierCurveTo(a[0], a[1], a[0], a[1], a[2], a[3]); break; } // approximation: first control = current point
        case 'y': path.bezierCurveTo(a[0], a[1], a[2], a[3], a[2], a[3]); break;
        case 'h': path.closePath(); break;
        case 're': path.rect(a[0], a[1], a[2], a[3]); break;
        case 'W': pending = 'nonzero'; break;
        case 'W*': pending = 'evenodd'; break;
        case 'sh': ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = css(other); ctx.fillRect(0, 0, W, Hh); ctx.restore(); break;
        case 'BI': ctx.fillStyle = css(other); ctx.fillRect(0, 0, 1, 1); break;
        case 'Do': {
          const xd = res && doc.resolve(res.get('XObject'));
          const ref = xd && a[0] && xd.get(a[0].name);
          const xo = ref instanceof Ref ? doc.get(ref.n) : null;
          if (!xo || !xo.stream) break;
          const sub = doc.resolve(xo.dict.get('Subtype'));
          ctx.save();
          if (sub && sub.name === 'Form') {
            const mat = doc.resolve(xo.dict.get('Matrix'));
            const m2 = mat ? mul(mat.map(v => doc.resolve(v)), cur) : cur;
            T(m2);
            const bb = doc.resolve(xo.dict.get('BBox'));
            if (bb) { const b = bb.map(v => doc.resolve(v)); const p = new Path2D(); p.rect(b[0], b[1], b[2] - b[0], b[3] - b[1]); ctx.clip(p); }
            run(xo, doc.resolve(xo.dict.get('Resources')) || res, m2, depth + 1);
          } else { ctx.fillStyle = css(other); ctx.fillRect(0, 0, 1, 1); }
          ctx.restore(); T(cur);
          break;
        }
        default:
          if (PAINT_OPS.has(o.op)) {
            const rule = o.op.endsWith('*') ? 'evenodd' : 'nonzero';
            if (FILL_OPS.has(o.op)) { ctx.fillStyle = css(keyFor(res, fill)); ctx.fill(path, rule); }
            if (STROKE_OPS.has(o.op) || /^[Bbs]/.test(o.op)) { ctx.strokeStyle = css(stroke ? keyFor(res, stroke) : other); ctx.lineWidth = Math.max(lw, 0.01); ctx.stroke(path); }
            if (pending) ctx.clip(path, pending);
            path = new Path2D(); pending = null;
          }
      }
    }
  }
  const page = analysis.page || doc.firstPage();
  let contents = page.dict.get('Contents');
  contents = Array.isArray(doc.resolve(contents)) ? doc.resolve(contents) : [contents];
  for (const r of contents) { const o = doc.get(r.n); if (o) { ctx.save(); run(o, page.resources, base, 0); ctx.restore(); } }
  const px = ctx.getImageData(0, 0, W, Hh).data;
  const counts = new Array(keys.length).fill(0);
  const occ = new Uint8Array(W * Hh);
  for (let i = 0, p = 0; i < occ.length; i++, p += 4) {
    if (px[p + 3] === 0) continue;
    occ[i] = 1;
    if (px[p + 3] === 255 && px[p + 2] === 77) { const id = (px[p] - 1) + (px[p + 1] - 1) * 250; if (id >= 0 && id < keys.length) counts[id]++; }
  }
  return { W, H: Hh, ppi, keys, info, counts, occ };
}

// A lettering logo moved out on its own: its shapes' box (stream units), the margin its form's
// BBox gets so outlines aren't cut (twice the widest stroke; Illustrator clips to the BBox, so
// a big margin makes the logo look bigger to the script), and that BBox on the page (points).
export function textLogoGeom(analysis, ids) {
  const cs = ids.map(i => analysis.candidates[i]);
  const st = analysis.streams.get(cs[0].objNum);
  let bb = null, lw = 0;
  for (const c of cs)
    for (const sh of [...c.glyphs, ...(c.outlines || (c.outline ? [c.outline] : [])), ...(c.extra || [])]) {
      bb = bb ? [Math.min(bb[0], sh.bbox[0]), Math.min(bb[1], sh.bbox[1]), Math.max(bb[2], sh.bbox[2]), Math.max(bb[3], sh.bbox[3])] : sh.bbox.slice();
      if (/^[SsBb]/.test(sh.op)) lw = Math.max(lw, sh.lwPt || 0);   // stroked (S, s, B, b...)
    }
  const pad = 2 * lw + 0.01 * Math.max(bb[2] - bb[0], bb[3] - bb[1]);
  const m = st.ctm, P = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const q = [P(bb[0] - pad, bb[1] - pad), P(bb[2] + pad, bb[1] - pad), P(bb[0] - pad, bb[3] + pad), P(bb[2] + pad, bb[3] + pad)];
  const xs = q.map(v => v[0]), ys = q.map(v => v[1]);
  return { bb, pad, pageBox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
}

// Left/right edges of the garment panel around (xIn, yIn) (inches from the artboard's top-left):
// walk out along that row until 0.75 in of unpainted artboard. Returns {l, r, c} in inches, or null.
export function panelSpan(map, xIn, yIn) {
  const { W, H, ppi, occ } = map;
  const y = Math.round(yIn * ppi), x0 = Math.round(xIn * ppi), gap = Math.ceil(0.75 * ppi);
  if (y < 0 || y >= H || x0 < 0 || x0 >= W) return null;
  const edge = dir => {
    let last = x0, empty = 0;
    for (let x = x0; x >= 0 && x < W; x += dir) {
      if (occ[y * W + x]) { last = x; empty = 0; } else if (++empty >= gap) break;
    }
    return last;
  };
  const l = edge(-1) / ppi, r = (edge(1) + 1) / ppi;
  return { l, r, c: (l + r) / 2 };
}

// Best spot for a w x h (inches) block in empty space: as far as possible from any artwork
// and the artboard edge. Returns {x, y} (inches from the artboard's top-left) and clearance (in).
export function bestEmptySpot(map, wIn, hIn) {
  const { W, H, ppi, occ } = map;
  const INF = 1e9, d = new Float32Array(W * H);
  for (let i = 0; i < d.length; i++) d[i] = occ[i] ? 0 : INF;
  // the artboard edge counts as an obstacle
  for (let x = 0; x < W; x++) { d[x] = Math.min(d[x], 1); d[(H - 1) * W + x] = Math.min(d[(H - 1) * W + x], 1); }
  for (let y = 0; y < H; y++) { d[y * W] = Math.min(d[y * W], 1); d[y * W + W - 1] = Math.min(d[y * W + W - 1], 1); }
  // chamfer distance (3-4), in pixels
  const a = 1, b = Math.SQRT2;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; let v = d[i];
    if (x > 0) v = Math.min(v, d[i - 1] + a);
    if (y > 0) { v = Math.min(v, d[i - W] + a); if (x > 0) v = Math.min(v, d[i - W - 1] + b); if (x < W - 1) v = Math.min(v, d[i - W + 1] + b); }
    d[i] = v;
  }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
    const i = y * W + x; let v = d[i];
    if (x < W - 1) v = Math.min(v, d[i + 1] + a);
    if (y < H - 1) { v = Math.min(v, d[i + W] + a); if (x < W - 1) v = Math.min(v, d[i + W + 1] + b); if (x > 0) v = Math.min(v, d[i + W - 1] + b); }
    d[i] = v;
  }
  const rw = Math.ceil(wIn * ppi), rh = Math.ceil(hIn * ppi);
  if (rw >= W || rh >= H) return null;
  // sliding-window minimum: rows, then columns
  const rowMin = new Float32Array((W - rw + 1) * H);
  for (let y = 0; y < H; y++) for (let x = 0; x <= W - rw; x++) {
    let m = INF; for (let k = 0; k < rw; k++) { const v = d[y * W + x + k]; if (v < m) m = v; }
    rowMin[y * (W - rw + 1) + x] = m;
  }
  let best = -1, bx = 0, by = 0;
  const CW = W - rw + 1;
  for (let x = 0; x < CW; x++) for (let y = 0; y <= H - rh; y++) {
    let m = INF; for (let k = 0; k < rh; k++) { const v = rowMin[(y + k) * CW + x]; if (v < m) { m = v; if (m <= best) break; } }
    if (m > best) { best = m; bx = x; by = y; }
  }
  return { x: bx / ppi, y: by / ppi, clearance: best / ppi };
}
