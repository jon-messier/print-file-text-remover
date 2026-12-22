// Assemble tools/LiveTextBatch.jsx from template.jsx + code copied verbatim from LiveTextBuilder_v13.jsx.
// Usage (from the repo root):  node source/build-batch.cjs source/LiveTextBuilder_v13.jsx source/template.jsx tools/LiveTextBatch.jsx
// The line ranges below are the v12 line numbers; v13 has 39 extra preset lines above all of them.
// If you add or remove lines ABOVE line 391 of v13, update V13_SHIFT (and check the output).
const fs = require('fs');
const V13_SHIFT = 39;
const v13 = fs.readFileSync(process.argv[2], 'utf8').split(/\r?\n/);
const r = (a, b, indent = '') => v13.slice(a - 1 + V13_SHIFT, b + V13_SHIFT).map(l => l ? indent + l : l).join('\n');
const parts = {
  HELPERS: r(395, 398),
  LIBRARY: r(352, 386),
  COLORS: r(452, 486, '    '),
  BUILD: r(1185, 1282, '    '),
  CMYK: r(1286, 1300, '    '),
  PLACE: r(1309, 1329, '    '),
  BACK: r(1333, 1383, '    '),
  FRONT: r(1387, 1409, '    '),
};
// Double outline (web Release 18): a second, wider stroke under the first. Patched into the
// verbatim v13 code so v13 itself stays untouched; each patch must match exactly once.
const patch = (key, from, to) => {
  const n = parts[key].split(from).length - 1;
  if (n !== 1) throw new Error(`patch for ${key} matched ${n} times: ${from}`);
  parts[key] = parts[key].replace(from, () => to);
};
patch('BUILD', 'var hasStroke = spec.stroke.kind !== "none" && spec.sw > 0;',
  'var hasStroke = spec.stroke.kind !== "none" && spec.sw > 0;\n' +
  '            var hasStroke2 = hasStroke && !!spec.stroke2 && spec.stroke2.kind !== "none" && spec.sw2 > 0;\n' +
  '            var edge = hasStroke ? (hasStroke2 ? Math.max(spec.sw, spec.sw2) : spec.sw) : 0;   // outermost outline');
patch('BUILD', 'var targetInk = spec.height * PT_PER_IN - (hasStroke ? spec.sw : 0);',
  'var targetInk = spec.height * PT_PER_IN - edge;');
patch('BUILD', 'return { frame: tf, spec: spec, hasStroke: hasStroke, half: hasStroke ? spec.sw / 2 : 0, label: label };',
  'return { frame: tf, spec: spec, hasStroke: hasStroke, hasStroke2: hasStroke2, half: edge / 2, label: label };');
patch('BUILD', `            log(L.label + ": add stroke");`,
  `            if (L.hasStroke2) {          // outer outline first: the next stroke is inserted above it
                log(L.label + ": add outer stroke");
                app.executeMenuCommand("Adobe New Stroke Shortcut");
                setStrokeDefaults(specToColor(L.spec.stroke2), L.spec.sw2);
                app.redraw();   // REQUIRED
            }

            log(L.label + ": add stroke");`);
// Release 19: pass the outer outline through (Release 18 dropped it here), and arched back names.
patch('BACK', 'var L = makeLine({ text: src2.text, font: src2.font, height: h, sw: src2.sw, fill: src2.fill, stroke: src2.stroke }, layer, "back " + role);\n                    made.push(L.frame);\n                    if (rot === 180) L.frame.rotate(180);\n                    var b = measureInk(L.frame);\n                    var dy = rot === 180 ? (T + off * PT_PER_IN + L.half) - b[3] : (T - off * PT_PER_IN - L.half) - b[1];\n                    L.frame.translate(X - (b[0] + b[2]) / 2, dy);\n',
  'var lineSpec = { text: src2.text, font: src2.font, height: h, sw: src2.sw, fill: src2.fill, stroke: src2.stroke, stroke2: src2.stroke2, sw2: src2.sw2 };\n' +
  '                    var L;\n' +
  '                    if (role === "name" && src2.arch) {\n' +
  '                        L = makeArchLine(lineSpec, src2.arch, layer, X, rot === 180 ? T + off * PT_PER_IN : T - off * PT_PER_IN, rot);\n' +
  '                        made.push(L.frame);\n' +
  '                    } else {\n' +
  '                    L = makeLine(lineSpec, layer, "back " + role);\n' +
  '                    made.push(L.frame);\n' +
  '                    if (rot === 180) L.frame.rotate(180);\n' +
  '                    var b = measureInk(L.frame);\n' +
  '                    var dy = rot === 180 ? (T + off * PT_PER_IN + L.half) - b[3] : (T - off * PT_PER_IN - L.half) - b[1];\n' +
  '                    L.frame.translate(X - (b[0] + b[2]) / 2, dy);\n' +
  '                    }\n');
patch('FRONT', 'var L = makeLine({ text: f.text, font: f.font, height: f.height, sw: f.sw, fill: f.fill, stroke: f.stroke }, layer, "front number");',
  'var L = makeLine({ text: f.text, font: f.font, height: f.height, sw: f.sw, fill: f.fill, stroke: f.stroke, stroke2: f.stroke2, sw2: f.sw2 }, layer, "front number");');
// The arched name: type on an oval path, letters turned to follow it (Rainbow), each letter's
// middle on the path, centred on the top of the oval, tracking from the web page. Sized from one
// letter's height exactly like a straight line, and placed so the letter at the top of the arch
// fills the name's slot (its top at the slot top; the gap is measured from its bottom).
patch('BUILD', '        function setStrokeDefaults(col, wgt) {',
  `        function makeArchLine(spec, arch, layer, X, slotTop, rot) {
            var label = "back name (arched)";
            var L = makeLine(spec, layer, label);              // straight first: font size from one letter's height
            var size = charAttrs(L.frame).size;
            var b = measureInk(L.frame);                         // relative to the baseline at y = 0
            var inkH = b[1] - b[3], inkMid = (b[1] + b[3]) / 2;
            L.frame.remove();
            var rx = arch.w * PT_PER_IN / 2, ry = arch.h * PT_PER_IN / 2, s = rot === 180 ? -1 : 1;
            // the middle of the top letter (the arch top) sits half a letter + half the outline below the slot top
            var ax = X, ay = slotTop - s * (L.half + inkH / 2);
            // oval starting at its bottom, running so the text along its top reads left to right
            // (for 180 the whole thing is turned around the arch top)
            var K = 0.5522847498;
            var P = [[0, -2 * ry, -1, 0, rx], [-rx, -ry, 0, 1, ry], [0, 0, 1, 0, rx], [rx, -ry, 0, -1, ry]];
            log(label + ": oval " + round(arch.w, 3) + " x " + round(arch.h, 3) + " in, tracking " + arch.tracking);
            var path = layer.pathItems.add();
            var anchors = [];
            for (var i = 0; i < 4; i++) anchors.push([ax + s * P[i][0], ay + s * P[i][1]]);
            path.setEntirePath(anchors);
            path.closed = true;
            for (i = 0; i < 4; i++) {
                var pp = path.pathPoints[i], tx = s * P[i][2], ty = s * P[i][3], len = K * P[i][4];
                pp.rightDirection = [anchors[i][0] + tx * len, anchors[i][1] + ty * len];
                pp.leftDirection = [anchors[i][0] - tx * len, anchors[i][1] - ty * len];
                pp.pointType = PointType.SMOOTH;
            }
            path.filled = false; path.stroked = false;
            var tf = layer.textFrames.pathText(path);
            tf.contents = spec.text;
            charAttrs(tf).textFont = app.textFonts.getByName(spec.font);
            charAttrs(tf).size = size;
            charAttrs(tf).horizontalScale = 100;
            charAttrs(tf).verticalScale = 100;
            charAttrs(tf).tracking = arch.tracking;
            charAttrs(tf).baselineShift = -inkMid;             // letter middles on the path ("center")
            var k = new GrayColor(); k.gray = 100;
            charAttrs(tf).fillColor = k;
            charAttrs(tf).strokeColor = new NoColor();
            tf.textRange.paragraphAttributes.justification = Justification.CENTER;
            app.redraw();
            var o = measureInk(tf), top = s > 0 ? o[1] : o[3];
            log(label + ": " + round(size, 3) + " pt, top of arch " + round((s > 0 ? top + L.half - slotTop : slotTop - (top - L.half)) / PT_PER_IN, 3) + " in from the slot top (0 = exact)");
            L.frame = tf; L.arched = true;
            return L;
        }

        function setStrokeDefaults(col, wgt) {`);
let t = fs.readFileSync(process.argv[3], 'utf8');
for (const [k, v] of Object.entries(parts)) {
  if (!t.includes(`//@@${k}@@`)) { if (k === 'CMYK') continue; throw new Error('missing slot ' + k); }
  t = t.replace(`//@@${k}@@`, () => v);
}
fs.writeFileSync(process.argv[4], t);
console.log('wrote', process.argv[4], t.split('\n').length, 'lines');
