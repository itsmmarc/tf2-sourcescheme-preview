// ---------------------------------------------------------------------------
// Gradient borders: a model of color stops that's sampled into a line
// border's 1px strips, and the text edit that writes those strips (and the
// model, as a comment above the border) back into a .res file.
// Shared by the border preview webview and the extension host.
// ---------------------------------------------------------------------------
(function (root) {
  'use strict';
  const KV = root.KV || (typeof require !== 'undefined' ? require('./kv.js') : null);

  const SIDES = ['left', 'top', 'right', 'bottom'];
  const SIDE_KEY = { left: 'Left', right: 'Right', top: 'Top', bottom: 'Bottom' };
  const WRITE_ORDER = ['left', 'right', 'top', 'bottom'];
  const COMMENT = 'gradient-editor';
  const COMMENT_RE = /^[ \t]*\/\/[ \t]*gradient-editor[ \t]+(\{.*\})[ \t]*$/;
  const MAX_SLIDER = 32;

  // ---------- colors ----------
  const toLin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const toSrgb = v => { v = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055; return Math.max(0, Math.min(255, Math.round(v * 255))); };
  // blended in linear light, the way the rest of the preview blends
  function mix(a, b, w) {
    return [0, 1, 2].map(i => toSrgb(toLin(a[i]) + (toLin(b[i]) - toLin(a[i])) * w))
      .concat(Math.round(a[3] + (b[3] - a[3]) * w));
  }

  // ---------- the model ----------
  // group: { n, method: 'smooth'|'stripes', stops: [{ at 0–100, color: ref, mid 5–95 }],
  //          offsetMode: 'none'|'stair'|'rstair'|'custom', custom: [[start, end], ...] }
  // model: { v: 1, link, groups: { all } or { left, top, right, bottom }, inset: [l, t, r, b], insetLink }
  const clone = o => JSON.parse(JSON.stringify(o));
  function defaultGroup() {
    return { n: 3, method: 'smooth', stops: [{ at: 0, color: '255 255 255 255', mid: 50 }, { at: 100, color: '255 255 255 0', mid: 50 }], offsetMode: 'none', custom: [] };
  }
  const round1 = v => Math.round(v * 10) / 10;

  function offsetModeOf(lines) {
    const n = lines.length;
    if (!n) return { mode: 'none', custom: [] };
    const custom = lines.map(l => [l.start | 0, l.end | 0]);
    const all = f => custom.every(([s, e], i) => s === f(i) && e === f(i));
    if (all(() => 0)) return { mode: 'none', custom };
    if (all(i => i)) return { mode: 'stair', custom };
    if (n > 1 && all(i => n - 1 - i)) return { mode: 'rstair', custom };
    return { mode: 'custom', custom };
  }

  // a group that reproduces a side's lines exactly: a stop on every line
  function groupFromLines(lines) {
    if (!lines.length) return defaultGroup();
    const n = lines.length;
    const stops = n === 1 ? [{ at: 0, color: lines[0].ref, mid: 50 }, { at: 100, color: lines[0].ref, mid: 50 }]
      : lines.map((l, i) => ({ at: round1(i / (n - 1) * 100), color: l.ref, mid: 50 }));
    const o = offsetModeOf(lines);
    return { n, method: 'smooth', stops, offsetMode: o.mode, custom: o.custom };
  }
  const sameLines = (a, b) => a.length === b.length && a.every((l, i) => l.ref.trim().toLowerCase() === b[i].ref.trim().toLowerCase() && (l.start | 0) === (b[i].start | 0) && (l.end | 0) === (b[i].end | 0));

  // a model for a parsed line border (Scheme.border()) with no saved settings
  function fromBorder(b) {
    const s = b.sides;
    const link = SIDES.every(k => sameLines(s[k], s.left));
    const groups = link ? { all: groupFromLines(s.left) } : Object.fromEntries(SIDES.map(k => [k, groupFromLines(s[k])]));
    const inset = (b.inset || [0, 0, 0, 0]).slice(0, 4);
    return { v: 1, link, groups, inset, insetLink: inset.every(v => v === inset[0]) };
  }

  function normalize(m) {
    if (!m || typeof m !== 'object' || !m.groups) return null;
    const fixGroup = g => {
      if (!g || !Array.isArray(g.stops) || g.stops.length < 1) return defaultGroup();
      const out = Object.assign(defaultGroup(), g);
      out.n = Math.max(1, Math.min(256, Math.round(+out.n) || 1));
      if (!['smooth', 'stripes'].includes(out.method)) out.method = 'smooth';
      if (!['none', 'stair', 'rstair', 'custom'].includes(out.offsetMode)) out.offsetMode = 'none';
      out.stops = out.stops.map(s => ({ at: Math.max(0, Math.min(100, +s.at || 0)), color: String(s.color || '255 255 255 255'), mid: Math.max(5, Math.min(95, +s.mid || 50)) }));
      if (out.stops.length === 1) out.stops.push(Object.assign({}, out.stops[0], { at: 100 }));
      out.custom = Array.isArray(out.custom) ? out.custom.map(c => [c[0] | 0, c[1] | 0]) : [];
      return out;
    };
    const link = m.link !== false;
    const groups = link ? { all: fixGroup(m.groups.all || m.groups.left) } : Object.fromEntries(SIDES.map(k => [k, fixGroup(m.groups[k] || m.groups.all)]));
    const inset = Array.isArray(m.inset) ? [0, 1, 2, 3].map(i => Math.max(0, m.inset[i] | 0)) : [0, 0, 0, 0];
    return { v: 1, link, groups, inset, insetLink: m.insetLink !== false && inset.every(v => v === inset[0]) };
  }

  const groupFor = (m, side) => m.link ? m.groups.all : m.groups[side];
  const sortedStops = g => g.stops.map((s, i) => Object.assign({ i }, s)).sort((a, b) => a.at - b.at || a.i - b.i);

  // The color at t (0–100): { ref, rgba } where ref is the stop's own
  // reference when the sample lands on a stop, else raw "R G B A".
  // resolve(ref) → [r, g, b, a] or null
  function sample(g, t, resolve) {
    const st = sortedStops(g);
    const rgbaOf = s => resolve(s.color) || [255, 255, 255, 255];
    const at = s => ({ ref: s.color, rgba: rgbaOf(s), stop: s.i });
    if (t <= st[0].at + 0.5) return at(st[0]);
    const last = st[st.length - 1];
    if (t >= last.at - 0.5) return at(last);
    for (let k = 0; k < st.length - 1; k++) {
      const a = st[k], b = st[k + 1];
      if (Math.abs(t - b.at) < 0.5) return at(b);
      if (t > b.at) continue;
      if (Math.abs(t - a.at) < 0.5) return at(a);
      const m = a.mid / 100, u = b.at > a.at ? (t - a.at) / (b.at - a.at) : 1;
      if (g.method === 'stripes') return at(u < m ? a : b);
      const w = u <= m ? 0.5 * u / m : 0.5 + 0.5 * (u - m) / (1 - m);
      if (w <= 0) return at(a);
      if (w >= 1) return at(b);
      const c = mix(rgbaOf(a), rgbaOf(b), w);
      return { ref: c.join(' '), rgba: c, stop: -1 };
    }
    return at(last);
  }

  function offsetsFor(g) {
    const n = g.n;
    return Array.from({ length: n }, (_, i) => {
      if (g.offsetMode === 'stair') return [i, i];
      if (g.offsetMode === 'rstair') return [n - 1 - i, n - 1 - i];
      if (g.offsetMode === 'custom') return (g.custom[i] || [0, 0]).slice();
      return [0, 0];
    });
  }

  // line i of n sits at i / (n - 1) along the gradient: line 1 (the outer
  // edge) is 0%, the innermost 100%
  function linesFor(g, resolve) {
    const off = offsetsFor(g);
    return Array.from({ length: g.n }, (_, i) => {
      const s = sample(g, g.n === 1 ? 0 : i / (g.n - 1) * 100, resolve);
      return { ref: s.ref, rgba: s.rgba, ok: true, offset: off[i].join(' '), start: off[i][0], end: off[i][1], stop: s.stop };
    });
  }
  // → { left, top, right, bottom } of lines, shaped like Scheme.border().sides
  function sidesFor(m, resolve) {
    return Object.fromEntries(SIDES.map(k => [k, linesFor(groupFor(m, k), resolve)]));
  }
  // does the model write exactly the border that's in the file?
  function matches(m, b, resolve) {
    const s = sidesFor(m, resolve);
    return SIDES.every(k => sameLines(s[k], b.sides[k])) && [0, 1, 2, 3].every(i => (b.inset[i] | 0) === (m.inset[i] | 0));
  }

  // ---------- the comment above the border ----------
  function readComment(text, keyS) {
    if (!text || keyS == null) return null;
    const ls = KV.lineStart(text, keyS);
    if (ls === 0) return null;
    const pls = KV.lineStart(text, ls - 1);
    const mm = COMMENT_RE.exec(text.slice(pls, ls - 1).replace(/\r$/, ''));
    if (!mm) return null;
    try { return normalize(JSON.parse(mm[1])); } catch (e) { return null; }
  }
  // what's saved: the model, without the derived custom offsets of preset modes
  function commentJson(m) {
    const c = clone(m);
    for (const g of Object.values(c.groups)) {
      if (g.offsetMode !== 'custom') delete g.custom;
      for (const s of g.stops) { s.at = round1(s.at); s.mid = round1(s.mid); }
    }
    return JSON.stringify(c);
  }

  // ---------- writing it into the file ----------
  // The border's block in a file: the last condition-passing block named
  // `name` (ignoring case) whose parent is a "Borders" block
  function findBorder(nodes, name) {
    const want = name.toLowerCase();
    let found = null;
    const walk = (list, parentKey) => {
      for (const n of list || []) {
        if (!n.block || !n.condOk) continue;
        if (parentKey === 'borders' && n.key.toLowerCase() === want) found = n;
        walk(n.children, n.key.toLowerCase());
      }
    };
    walk(nodes, '');
    return found;
  }

  const MANAGED = new Set(['inset', 'left', 'right', 'top', 'bottom']);
  const pair = (ind, k, v) => { const q = KV.quote(k); return ind + q + ' '.repeat(Math.max(2, 16 - q.length)) + KV.quote(v); };

  // The lines that replace the border's inset and sides
  function blockLines(m, resolve, ind, unit) {
    const s = sidesFor(m, resolve), out = [pair(ind, 'inset', m.inset.join(' '))];
    for (const k of WRITE_ORDER) {
      out.push(ind + KV.quote(SIDE_KEY[k]), ind + '{');
      s[k].forEach((l, i) => {
        const i2 = ind + unit, i3 = i2 + unit;
        out.push(i2 + KV.quote(String(i + 1)), i2 + '{', pair(i3, 'color', l.ref), pair(i3, 'offset', l.offset), i2 + '}');
      });
      out.push(ind + '}');
    }
    return out;
  }

  // One { from, to, insert } edit on `text` that rewrites border `name`'s
  // inset and sides from the model and saves the model in a comment above it.
  // Every other key in the block, and any comments between them, are kept.
  // Returns null when the file has no such border.
  function borderEdit(text, name, m, resolve) {
    const parsed = KV.parse(text, null);
    const node = findBorder(parsed.nodes, name);
    if (!node || node.close == null) return null;
    const nl = /\r\n/.test(text) ? '\r\n' : '\n';
    const unit = KV.indentUnit(text), keyInd = KV.indentOf(text, node.keyS);
    const kids = node.children || [];
    const ind = kids.length ? KV.indentOf(text, kids[0].keyS) : keyInd + unit;
    // the block's inside, less the keys the editor writes
    const innerFrom = node.open + 1, innerTo = node.close;
    const cuts = kids.filter(c => MANAGED.has(c.key.toLowerCase())).map(c => {
      const end = c.end != null ? c.end : c.keyE;
      const ls = KV.lineStart(text, c.keyS), le = KV.lineEnd(text, end);
      const whole = /^[ \t]*$/.test(text.slice(ls, c.keyS)) && /^[ \t]*(\/\/.*)?\r?$/.test(text.slice(end, le));
      return whole ? [Math.max(innerFrom, ls), Math.min(innerTo, le + 1)] : [c.keyS, end];
    }).sort((a, b) => a[0] - b[0]);
    const at = cuts.length ? cuts[0][0] : null;
    let inner = '', pos = innerFrom, mark = -1;
    for (const [a, b] of cuts) { inner += text.slice(pos, a); if (mark < 0) mark = inner.length; pos = b; }
    inner += text.slice(pos, innerTo);
    const gen = blockLines(m, resolve, ind, unit).join(nl) + nl;
    if (at == null) {
      // nothing to replace: add the lines before the closing brace
      inner = inner.replace(/[ \t]*$/, '');
      if (!/\n$/.test(inner)) inner += nl;
      inner += gen + keyInd;
    } else {
      // where the first replaced key was, on a line of its own
      const head = inner.slice(0, mark), tail = inner.slice(mark);
      inner = head + (/\n$/.test(head) || !head ? '' : nl) + gen + (/^[ \t]*\r?\n/.test(tail) || !tail.trim() ? tail.replace(/^[ \t]*\r?\n/, '') : keyInd + unit + tail.replace(/^[ \t]*/, ''));
      if (!/\n[ \t]*$/.test(inner)) inner += nl + keyInd;
    }
    const comment = keyInd + '// ' + COMMENT + ' ' + commentJson(m);
    const ls = KV.lineStart(text, node.keyS);
    const ownLine = /^[ \t]*$/.test(text.slice(ls, node.keyS));
    let from = ownLine ? ls : node.keyS, lead = ownLine ? comment + nl + text.slice(ls, node.keyS) : comment + nl + keyInd;
    if (ls > 0) {
      const pls = KV.lineStart(text, ls - 1);
      if (ownLine && COMMENT_RE.test(text.slice(pls, ls - 1).replace(/\r$/, ''))) from = pls;
    }
    const insert = lead + text.slice(node.keyS, innerFrom) + inner + '}';
    return { from, to: node.close + 1, insert };
  }

  const api = { SIDES, MAX_SLIDER, defaultGroup, fromBorder, normalize, groupFor, sortedStops, sample, offsetsFor, linesFor, sidesFor, matches,
    readComment, commentJson, findBorder, borderEdit, mix, clone };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Gradient = api;
})(typeof window !== 'undefined' ? window : globalThis);
