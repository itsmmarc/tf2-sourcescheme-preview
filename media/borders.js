// ---------------------------------------------------------------------------
// Border preview: a panel drawn with borders from resource/clientscheme.res
// or resource/sourcescheme.res and the files it #bases. By default it shows one
// border. With slots on, three slots stand for a button's border keys:
// hovering the panel shows the armed one and pressing it the selected one,
// the way TF2's CExButton picks its border.
// ---------------------------------------------------------------------------
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const { Scheme, rgbaCss } = window.SchemeLib;
  const Preview = window.Preview;
  const Gradient = window.Gradient;
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // CExButton::GetBorder (econ_controls.cpp): while the mouse is held the button
  // is selected and draws border_selected; hovered, it's armed and draws
  // border_armed; a key that isn't set falls back to border_default, then to
  // the Button's own scheme border.
  const SLOTS = [
    { key: 'border_default', state: 'default', label: 'Default' },
    { key: 'border_armed', state: 'armed', label: 'Hover (armed)' },
    { key: 'border_selected', state: 'pressed', label: 'Pressed (selected)' },
  ];
  const STATES = {
    default: { slots: [0], fallback: 'ButtonBorder' },
    armed: { slots: [1, 0], fallback: 'ButtonBorder' },
    pressed: { slots: [2, 0], fallback: 'ButtonDepressedBorder' },
  };
  const DEFAULT_SIZE = [120, 40];
  const ZOOMS = [0.5, 1, 1.5, 2, 3, 4, 6, 8];

  const saved = vscode.getState() || {};
  const S = {
    scheme: null, files: null, label: '', missing: [], yres: 1440, images: new Map(),
    slots: Array.isArray(saved.slots) ? saved.slots.slice(0, 3) : ['', '', ''],
    slotsOn: !!saved.slotsOn,
    target: saved.target != null ? saved.target : 0,
    size: Array.isArray(saved.size) ? saved.size : DEFAULT_SIZE.slice(),
    zoom: saved.zoom || 1, bg: saved.bg || '', showInset: !!saved.showInset,
    hover: false, down: false,
    // the text preview: a label in the panel's inset area, in one of the scheme's fonts
    sideW: saved.sideW || 380,
    text: Object.assign({ on: false, str: 'Sample Text', font: 'Default', align: 'center', color: '255 255 255 255' }, saved.text || {}),
    edit: null, // the gradient editor: { name, fsPath, model, side, sel, dirty, sentAt, fromComment }
  };
  while (S.slots.length < 3) S.slots.push('');
  const persist = () => vscode.setState({ slots: S.slots, slotsOn: S.slotsOn, target: S.target, size: S.size, zoom: S.zoom, bg: S.bg, showInset: S.showInset, text: S.text, sideW: S.sideW });
  const scale = () => S.yres / 480; // HUD panels are laid out on the 480-line proportional base
  const hpx = v => Math.floor(v * scale() + 1e-6);
  const resolveRgba = ref => { const r = S.scheme && S.scheme.resolve(ref); return r && r.ok ? r.rgba : null; };

  // ---------- layout ----------
  const comboHtml = (id, label, placeholder) => `
    <div class="combo" role="combobox" aria-haspopup="listbox" aria-expanded="false">
      <input class="cin" id="${id}" spellcheck="false" autocomplete="off" placeholder="${placeholder}" aria-label="${label}" aria-autocomplete="list" aria-controls="${id}-list">
      <button class="carr" tabindex="-1" aria-label="Show all">▾</button>
      <ul class="clist" id="${id}-list" role="listbox" hidden></ul>
    </div>`;
  $('#app').innerHTML = `
    <header class="bar">
      <label class="tog" title="Preview a button's default, hover and pressed borders"><input type="checkbox" id="t-slots"> Button borders</label>
      <label class="tog" title="Outline the area the panel's contents paint in: the panel less the border's inset"><input type="checkbox" id="t-inset"> Show inset</label>
      <label class="lbl" for="t-bg">bgcolor</label>
      <div class="bgcombo" title="The panel's background: a color from your scheme, or R G B A">${comboHtml('t-bg', 'bgcolor: type to search colors, or enter R G B A', 'none')}</div>
      <div class="sizes">
        <label><span class="lbl">wide</span> <input class="num" type="number" id="t-wide" min="1" step="1" title="The panel's wide, in HUD units"></label>
        <label><span class="lbl">tall</span> <input class="num" type="number" id="t-tall" min="1" step="1" title="The panel's tall, in HUD units"></label>
        <span class="muted" id="pxsize"></span>
      </div>
      <span class="grow"></span>
      <label class="lbl" for="t-zoom">Zoom</label>
      <select id="t-zoom">${ZOOMS.map(z => `<option value="${z}">${z * 100}%</option>`).join('')}</select>
    </header>
    <main class="main bmain" id="bmain">
      <div class="bsplit" id="split" title="Drag to resize the side panel. Double-click to reset." role="separator" aria-orientation="vertical"></div>
      <section class="stagewrap" id="stagewrap">
        <div class="bstage" id="stage">
          <div class="bpanel" id="panel"><div class="btext" id="btext"></div><canvas class="bcanvas" id="bcanvas" aria-hidden="true"></canvas><div class="binset" id="insetbox" hidden></div><div class="bgrip" id="grip" title="Drag to resize. Double-click to reset."></div></div>
        </div>
      </section>
      <aside class="side" id="side" aria-label="Border preview settings">
        <div class="head"><div><span class="eyebrow" id="kind">ClientScheme borders</span><h2 id="hud"></h2></div></div>
        <h3 id="slotshead">Border</h3>
        ${SLOTS.map((s, i) => `
        <div class="slotcard" data-i="${i}">
          <div class="role"><b><span class="dot" aria-hidden="true"></span><span class="sname">${s.label}</span></b><span class="sloc"></span></div>
          <div class="key skey"><code class="muted">${s.key}</code></div>
          ${comboHtml('cin' + i, s.key + ': type to search borders', 'Not set')}
          <div class="sdetail"></div>
        </div>`).join('')}
        <section class="gedit" id="gedit" hidden aria-label="Gradient editor"></section>
        <h3><label class="tog" title="Draw a label in the panel's inset area"><input type="checkbox" id="x-on"> Text preview</label></h3>
        <div class="tcard" id="tcard">
          <label class="gf"><span class="lbl">Text</span><input class="cin solo" id="x-str" spellcheck="false" aria-label="Preview text"></label>
          <div class="gf"><span class="lbl">Font</span><div class="fcombo">${comboHtml('x-font', 'Font: type to search the scheme\'s fonts', 'Default')}</div></div>
          <div class="gf"><span class="lbl">Color</span><div class="xcombo">${comboHtml('x-col', 'Text color: type to search colors, or enter R G B A', '255 255 255 255')}</div></div>
          <div class="gf"><span class="lbl">Align</span><div class="seg" id="x-align" role="radiogroup" aria-label="Text alignment">${['west', 'center', 'east'].map(a => `<button data-a="${a}" role="radio">${a}</button>`).join('')}</div></div>
          <div class="val muted" id="x-info"></div>
        </div>
        <h3>#base chain <span class="count" id="ncount"></span></h3><ol class="chain" id="chain"></ol>
      </aside>
    </main>
    <style id="bstyle"></style>`;

  // ---------- messages from the extension ----------
  window.addEventListener('message', e => {
    const m = e.data;
    if (m.type === 'scheme') loadScheme(m);
    else if (m.type === 'image') loadImage(m);
    else if (m.type === 'settings') { S.yres = m.screenHeight || 1440; render(); }
    else if (m.type === 'border') setFromLens(m.name, m.slot || 0);
    else if (m.type === 'font') loadFont(m);
    else if (m.type === 'editFailed') { if (S.edit) { S.edit.failed = `Couldn't find ${m.name} in ${m.file} to write to.`; updateEditor(); } }
    else if (m.type === 'empty') showEmpty();
  });

  function loadScheme(m) {
    const files = new Map();
    for (const f of m.files) files.set(f.key, { key: f.key, path: f.path, fsPath: f.fsPath, text: f.text, virtual: !!f.virtual, readOnly: !!f.virtual });
    S.files = files; S.label = m.label; S.missing = m.missing || [];
    // sourcescheme.res ends with the game's own SourceSchemeBase.res
    S.scheme = new Scheme({ files, entry: m.entry, engineKey: m.engineKey || null });
    S.kind = m.kind;
    $('#kind').textContent = m.kind === 'source' ? 'SourceScheme borders' : 'ClientScheme borders';
    const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' });
    S.names = [...S.scheme.borders.values()].map(b => b.key).sort(byName);
    S.colorNames = [...S.scheme.colors.values()].filter(c => !c.block).map(c => c.key).sort(byName);
    S.fontNames = [...S.scheme.fonts.values()].filter(f => f.block).map(f => f.key).sort(byName);
    $('.main').hidden = false;
    const empty = $('#empty'); if (empty) empty.remove();
    if (S.edit) syncEditor();
    render();
  }
  async function loadFont(m) {
    const bin = atob(m.data), buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    await window.Fonts.registerFile(m.path, buf.buffer, m.names || []);
    render();
  }

  function showEmpty() {
    S.scheme = null;
    $('.main').hidden = true;
    if (!$('#empty')) $('#app').insertAdjacentHTML('beforeend', `<div class="emptystate" id="empty"><strong>No scheme found</strong><p>Open a HUD folder that contains resource/clientscheme.res or sourcescheme.res, then click a border's Preview link.</p></div>`);
  }

  function imageFor(p) {
    const k = (p || '').toLowerCase();
    if (!k) return null;
    if (!S.images.has(k)) { S.images.set(k, null); vscode.postMessage({ type: 'image', path: p }); }
    return S.images.get(k);
  }
  function loadImage(m) {
    let img = false;
    if (m.data) {
      try {
        const bin = atob(m.data), buf = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
        img = window.VTF.decode(buf.buffer);
      } catch (e) { /* unreadable texture: keep the dashed placeholder */ }
    }
    S.images.set(m.path.toLowerCase(), img);
    render();
  }

  // ---------- which border shows ----------
  const stateNow = () => !S.slotsOn ? 'default' : S.down ? 'pressed' : S.hover ? 'armed' : SLOTS[S.target].state;
  // → { name, slot (index, or -1 for the Button's own scheme border) }
  function borderFor(state) {
    if (!S.slotsOn) return { name: S.slots[0], slot: 0 };
    const st = STATES[state];
    for (const i of st.slots) if (S.slots[i]) return { name: S.slots[i], slot: i };
    return { name: st.fallback, slot: -1 };
  }

  // ---------- drawing ----------
  function render() {
    const panel = $('#panel'), style = $('#bstyle');
    const w = hpx(S.size[0]), h = hpx(S.size[1]);
    panel.style.width = w + 'px'; panel.style.height = h + 'px';
    $('#stage').style.zoom = S.zoom;
    const sc = S.scheme, pick = borderFor(stateNow());
    const bgRes = sc && S.bg.trim() ? sc.resolve(S.bg) : null;
    const under = bgRes && bgRes.ok ? bgRes.rgba : null;
    let css0 = '';
    let b = sc && pick.name ? sc.border(pick.name) : null;
    // the border being edited draws from the editor straight away, not after the file round trip
    if (b && b.kind === 'lines' && S.edit && S.edit.name.toLowerCase() === b.name.toLowerCase())
      b = Object.assign({}, b, { sides: Gradient.sidesFor(S.edit.model, resolveRgba), inset: S.edit.model.inset.slice() });
    let bgc = under;
    if (b && b.kind === 'image') {
      const tint = b.color ? sc.resolve(b.color) : null, rgba = tint && tint.ok ? tint.rgba.slice(0, 3).concat(255) : null, img = imageFor(b.image);
      const body = Preview.imageBorderCss(b, img, S.yres, rgba);
      if (b.paintfirst) {
        // painted under the background, which blends over the texture
        const m = img && under && under[3] < 255 ? Preview.imageMean(img, rgba) : null;
        if (m) bgc = Preview.over(under, m);
        css0 = `#panel{${Preview.PAINT_FIRST}}#panel::before{${body};z-index:-1}#panel::after{${Preview.BG_OVER}}`;
      } else css0 = `#panel::after{${body}}`;
    }
    paintLines(b && b.kind === 'lines' ? b : null, under, w, h);
    let css = `#panel{background:${bgc ? rgbaCss(bgc) : 'transparent'};}` + css0;
    if (b && b.backgroundtype === 2) css += `#panel{border-radius:${Preview.cornerSize(S.yres)}px}`;
    style.textContent = css;
    // the area the panel's contents paint in: the panel less the border's inset
    const box = $('#insetbox'), [l, t, r, bt] = b ? b.inset : [0, 0, 0, 0];
    box.hidden = !S.showInset;
    Object.assign(box.style, { left: l + 'px', top: t + 'px', right: r + 'px', bottom: bt + 'px' });
    box.title = `inset ${l} ${t} ${r} ${bt}`;
    renderText(b);
    renderSide();
  }

  // Line borders paint into one canvas the panel's size, as Border::Paint
  // does: 1px lines, left, top, right, bottom, each blended over what's there.
  // One image (not nine background pieces) so fractional zoom and display
  // scaling can't open seams between pieces.
  function paintLines(b, under, w, h) {
    const cv = $('#bcanvas');
    cv.hidden = !b;
    if (!b || !w || !h) return;
    if (cv.width !== w) cv.width = w;
    if (cv.height !== h) cv.height = h;
    const px = new Array(w * h).fill(null);
    const rect = (x0, y0, x1, y1, c) => {
      for (let y = Math.max(0, y0); y < Math.min(h, y1); y++)
        for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) { const k = y * w + x; px[k] = Preview.over(c, px[k] || under); }
    };
    const each = (ls, f) => ls.forEach((l, i) => { if (l.rgba[3] > 0) f(l, i); });
    const { left: L, right: R, top: T, bottom: B } = b.sides;
    each(L, (l, i) => rect(i, l.start, i + 1, h - l.end, l.rgba));
    each(T, (l, i) => rect(l.start, i, w - l.end, i + 1, l.rgba));
    each(R, (l, i) => rect(w - 1 - i, l.start, w - i, h - l.end, l.rgba));
    each(B, (l, i) => rect(l.start, h - 1 - i, w - l.end, h - i, l.rgba));
    const ctx = cv.getContext('2d'), img = ctx.createImageData(w, h), d = img.data;
    for (let k = 0; k < px.length; k++) { const c = px[k]; if (c) { d[k * 4] = c[0]; d[k * 4 + 1] = c[1]; d[k * 4 + 2] = c[2]; d[k * 4 + 3] = c[3]; } }
    ctx.putImageData(img, 0, 0);
  }

  // ---------- side panel ----------
  const sw = c => `<span class="sw" title="${c ? esc(c.join(' ')) : ''}"><i style="background:${c ? rgbaCss(c) : 'transparent'}"></i></span>`;
  function defLink(node, label) {
    const f = node && node.file;
    if (!f || node.keyS == null) return esc(label);
    return `<a href="#" class="def" data-file="${esc(f.fsPath)}" data-off="${node.keyS}" title="Go to definition">${esc(label)}</a>`;
  }
  function loc(node) {
    const f = node && node.file;
    if (!f || node.keyS == null) return '';
    return `<a href="#" class="loc" data-file="${esc(f.fsPath)}" data-off="${node.keyS}" title="${esc(f.virtual ? 'The game\'s own SourceSchemeBase.res' : f.path)}">${esc(f.virtual ? 'SourceSchemeBase.res' : f.path.split('/').pop())}:${window.KV.lineNo(f.text, node.keyS)}</a>`;
  }
  function borderDetail(name) {
    const sc = S.scheme, { m, via } = sc.borderEntry(name);
    if (!m || !m.block) {
      const alias = via.length ? via.map(v => defLink(v.node, v.key)).join(' <span class="arrow">→</span> ') + ' <span class="arrow">→</span> ' : '';
      return { at: via[0] ? loc(via[0].node) : '', body: `<div class="key">${alias}${esc(via.length ? via[via.length - 1].value : name)}</div><div class="val bad">Not defined, so no border is drawn</div>` };
    }
    const b = sc.border(name);
    let body = via.length ? `<div class="key">${via.map(v => defLink(v.node, v.key)).concat(defLink(m.node, m.key)).join(' <span class="arrow">→</span> ')}</div>` : '';
    if (b.kind === 'image') {
      const img = S.images.get((b.image || '').toLowerCase());
      body += `<div class="val"><span class="muted">${b.scalable ? 'scalable_image' : 'image'}</span> <code>${esc(b.image)}</code>${img === false ? ' <span class="bad">not found in the HUD or the game\'s files</span>' : ''}</div>`;
      if (b.color) {
        const r = sc.resolve(b.color), cn = m.children.get('color');
        body += `<div class="val"><span class="line">${sw(r.ok ? r.rgba : null)}<span class="muted">color</span> ${defLink(cn && cn.node, b.color)}${r.ok ? '' : ' <span class="bad">undefined, so the image isn\'t tinted</span>'}</span></div>`;
      }
      if (b.scalable) {
        const dw = Math.floor((b.drawW || b.srcW) * S.yres / 480 + 1e-6), dh = Math.floor((b.drawH || b.srcH) * S.yres / 480 + 1e-6);
        body += `<div class="val muted">corners ${b.srcW} × ${b.srcH} in the texture, drawn ${dw} × ${dh} px at ${S.yres}p</div>`;
      }
    } else {
      // only undefined line colors are worth a row; the lines themselves are in the file
      const bad = Object.values(b.sides).flat().filter(l => !l.ok);
      body += bad.map(l => `<div class="val">${defLink(l.entry.node, l.ref)} <span class="bad">undefined</span></div>`).join('');
      const editing = S.edit && S.edit.name.toLowerCase() === m.key.toLowerCase();
      if (m.node.file.virtual) body += `<div class="val muted">In the game's SourceSchemeBase.res, so the gradient editor can't change it. Define it in your HUD to edit it.</div>`;
      else body += `<div class="val"><button class="gbtn" data-edit="${esc(m.key)}"${editing ? ' disabled' : ''}>${editing ? 'Editing below' : 'Edit gradient'}</button></div>`;
    }
    return { at: loc((via[0] || m).node), body };
  }

  function renderSide() {
    combos.forEach(c => c.sync());
    $('#t-slots').checked = S.slotsOn;
    $('#t-inset').checked = S.showInset;
    // a zoom between the presets (from Ctrl + scroll) gets its own entry
    const sel = $('#t-zoom');
    let opt = [...sel.options].find(o => +o.value === S.zoom);
    sel.querySelectorAll('option.custom').forEach(o => { if (o !== opt) o.remove(); });
    if (!opt) { opt = new Option(Math.round(S.zoom * 100) + '%', String(S.zoom)); opt.className = 'custom'; sel.add(opt, [...sel.options].findIndex(o => +o.value > S.zoom) >= 0 ? [...sel.options].findIndex(o => +o.value > S.zoom) : null); }
    sel.value = opt.value;
    const wide = $('#t-wide'), tall = $('#t-tall');
    // while dragging the corner the fields follow even if one has the focus
    if (S.resizing || document.activeElement !== wide) wide.value = S.size[0];
    if (S.resizing || document.activeElement !== tall) tall.value = S.size[1];
    $('#pxsize').textContent = `${hpx(S.size[0])} × ${hpx(S.size[1])} px at ${S.yres}p`;
    $('#slotshead').textContent = S.slotsOn ? 'Button borders' : 'Border';
    if (!S.scheme) return;
    $('#hud').textContent = S.label;
    const now = borderFor(stateNow()), state = stateNow();
    document.querySelectorAll('.slotcard').forEach(el => {
      const i = +el.dataset.i, s = SLOTS[i];
      el.hidden = !S.slotsOn && i > 0;
      el.classList.toggle('slots', S.slotsOn);
      el.classList.toggle('on', S.slotsOn && i === S.target);
      el.classList.toggle('now', S.slotsOn && state === s.state);
      el.querySelector('.sname').textContent = S.slotsOn ? s.label : '';
      el.querySelector('.skey').hidden = !S.slotsOn;
      const bad = S.slots[i] && !S.scheme.border(S.slots[i]);
      el.querySelector('.cin').classList.toggle('bad', !!bad);
      let at = '', body = '';
      if (S.slotsOn) {
        const pick = borderFor(s.state);
        if (pick.slot !== i) body += `<div class="val muted">Not set, so this state uses ${pick.slot >= 0 ? `<code>${SLOTS[pick.slot].key}</code>` : `the Button's scheme border <code>${STATES[s.state].fallback}</code>`}${pick.slot < 0 ? '' : ` (${esc(pick.name)})`}</div>`;
        if (pick.slot === i || pick.slot < 0) { const d = borderDetail(pick.name); at = d.at; body += d.body; }
      } else if (S.slots[0]) { const d = borderDetail(S.slots[0]); at = d.at; body = d.body; }
      else body = '<div class="val muted">No border chosen yet</div>';
      el.querySelector('.sloc').innerHTML = at;
      el.querySelector('.sdetail').innerHTML = body;
    });
    $('#panel').title = S.slotsOn ? `${{ default: 'Default', armed: 'Hover', pressed: 'Pressed' }[state]}: ${now.name}` : (now.name || '');
    queueFit();
    $('#ncount').textContent = `${S.names.length} borders`;
    $('#chain').innerHTML = S.scheme.chain.order.map(k => {
      const f = S.files.get(k);
      return f ? `<li><a href="#" class="def" data-file="${esc(f.fsPath)}" data-off="0">${esc(f.path)}</a></li>` : '';
    }).join('') + S.missing.map(m => `<li class="bad">${esc(m.ref)} <span class="muted">not found (from ${esc(m.from)})</span></li>`).join('');
  }

  // ---------- slots ----------
  function setSlot(i, name) {
    name = (name || '').trim();
    // use the definition's spelling when the name matches one ignoring case
    const m = S.scheme && name ? S.scheme.borders.get(name.toLowerCase()) : null;
    if (m) name = m.key;
    S.slots[i] = name; persist(); render();
  }
  function setTarget(i) { if (S.target === i || !S.slotsOn) return; S.target = i; persist(); render(); }
  // a border from a CodeLens link: Preview fills border_default, Armed and Selected their slots
  function setFromLens(name, slot) {
    if (!name) return;
    // Armed and Selected only make sense with Button borders, so they turn it on
    if (slot > 0 && !S.slotsOn) { S.slotsOn = true; S.hover = S.down = false; }
    // the panel shows the state that was just set while idle
    if (S.slotsOn) S.target = slot;
    setSlot(slot, name);
    const el = document.querySelector(`.slotcard[data-i="${slot}"]`);
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }

  // A dropdown that doubles as a search box: type to filter, arrows to move,
  // Enter or click to choose, Escape to put back what was there. Typed text
  // that isn't in the list is kept as it is.
  function combo(root, o) {
    const box = root.querySelector('.combo'), input = root.querySelector('.cin'), list = root.querySelector('.clist');
    let active = -1, items = [];
    const open = () => !list.hidden;
    const close = () => { list.hidden = true; box.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
    const fill = all => {
      const q = all ? '' : input.value.trim().toLowerCase();
      const names = o.names();
      const hits = q ? names.filter(n => n.toLowerCase().includes(q)).sort((a, b) => (b.toLowerCase().startsWith(q) - a.toLowerCase().startsWith(q))) : names;
      items = [''].concat(hits);
      // an empty box means "not set"; opening the full list starts at the current value
      active = q ? (hits.length ? 1 : 0) : all ? Math.max(0, items.findIndex(n => n.toLowerCase() === o.get().toLowerCase())) : 0;
      list.innerHTML = items.map((n, j) => `<li role="option" id="${input.id}-o${j}" data-j="${j}" class="${j === active ? 'act' : ''} ${n ? '' : 'none'}">` +
        (n ? `<span class="n">${o.swatch ? o.swatch(n) : ''}${hl(n, q)}</span><span class="w">${esc(o.meta(n))}</span>` : `<span class="n">${esc(o.none)}</span><span class="w">${esc(o.noneMeta ? o.noneMeta() : '')}</span>`) + '</li>').join('') +
        (q && !hits.length ? `<li class="empty">No match for "${esc(input.value.trim())}"${o.free ? `. Enter keeps it as typed.` : ''}</li>` : '');
      list.hidden = false; box.setAttribute('aria-expanded', 'true');
      move(0);
    };
    const move = d => {
      active = Math.max(0, Math.min(items.length - 1, active + d));
      list.querySelectorAll('li[data-j]').forEach(li => li.classList.toggle('act', +li.dataset.j === active));
      const li = list.querySelector(`li[data-j="${active}"]`);
      if (li) { li.scrollIntoView({ block: 'nearest' }); input.setAttribute('aria-activedescendant', li.id); }
    };
    const choose = j => { close(); o.set(items[j] || ''); input.value = o.get(); };
    const typedIsNew = () => { const v = input.value.trim().toLowerCase(); return v && !o.names().some(n => n.toLowerCase() === v); };
    input.addEventListener('focus', () => { if (o.focus) o.focus(); input.select(); });
    input.addEventListener('input', () => fill(false));
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (!open()) fill(true); else move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (open()) move(-1); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        // a typed value with no match (an R G B A color, say) is kept as typed
        if (open() && active > 0) choose(active);
        else if (open() && active === 0 && !typedIsNew()) choose(0);
        else { close(); o.set(input.value); }
        input.select();
      } else if (e.key === 'Escape') { if (open()) { e.preventDefault(); close(); } input.value = o.get(); input.select(); }
    });
    input.addEventListener('blur', () => { close(); if (input.value.trim() !== o.get()) o.set(input.value); });
    list.addEventListener('mousedown', e => {
      e.preventDefault(); // keep the focus in the box
      const li = e.target.closest('li[data-j]');
      if (li) choose(+li.dataset.j);
    });
    root.querySelector('.carr').addEventListener('mousedown', e => {
      e.preventDefault();
      if (open()) close(); else { input.focus(); fill(true); }
    });
    return { sync() { if (document.activeElement !== input) input.value = o.get(); } };
  }
  const hl = (n, q) => {
    if (!q) return esc(n);
    const at = n.toLowerCase().indexOf(q);
    return at < 0 ? esc(n) : esc(n.slice(0, at)) + '<mark>' + esc(n.slice(at, at + q.length)) + '</mark>' + esc(n.slice(at + q.length));
  };
  function fallbackText(i) {
    if (!S.slotsOn) return '';
    if (i === 0) return 'uses ButtonBorder';
    return `uses ${S.slots[0] ? 'border_default' : i === 2 ? 'ButtonDepressedBorder' : 'ButtonBorder'}`;
  }
  const borderMeta = n => {
    const m = S.scheme && S.scheme.borders.get(n.toLowerCase());
    return !m ? '' : m.block ? m.node.file.path.split('/').pop() : `→ ${m.value}`;
  };

  const combos = SLOTS.map((s, i) => combo(document.querySelector(`.slotcard[data-i="${i}"]`), {
    names: () => S.names || [], meta: borderMeta, none: 'Not set', noneMeta: () => fallbackText(i),
    get: () => S.slots[i], set: v => setSlot(i, v), focus: () => setTarget(i),
  }));
  combos.push(combo($('.bgcombo'), {
    names: () => S.colorNames || [], free: true, none: 'No background',
    meta: n => { const c = S.scheme.colors.get(n.toLowerCase()); return c ? c.value : ''; },
    swatch: n => { const r = S.scheme.resolve(n); return sw(r.ok ? r.rgba : null); },
    get: () => S.bg, set: v => { S.bg = v.trim(); persist(); render(); },
  }));
  // clicking anywhere in a slot that isn't a control or a link selects it
  document.querySelectorAll('.slotcard').forEach(el => el.addEventListener('click', e => {
    if (e.target.closest('a,input,button,.clist')) return;
    setTarget(+el.dataset.i);
  }));

  // ---------- the gradient editor ----------
  // A Photoshop-style gradient of color stops, sampled into a line border's
  // 1px strips: line 1 (the outer edge) at 0%, the innermost at 100%. Every
  // change is written into the border's file straight away, with the
  // editor's settings in a comment above the border so it opens the same way
  // next time.
  const OFFSET_MODES = [['none', 'None'], ['stair', 'Staircase'], ['rstair', 'Reverse staircase'], ['custom', 'Custom']];
  const SIDE_LABEL = { left: 'Left', top: 'Top', right: 'Right', bottom: 'Bottom' };
  const INSET_LABEL = ['Left', 'Top', 'Right', 'Bottom'];
  // A tiny box with five strips a side, offset the way the mode writes them
  // and painted in the game's order (left, top, right, bottom), so Reverse
  // staircase shows its cut corners and None its crossing lines
  function offsetIcon(mode) {
    const n = 5, W = 14, shades = ['#f2f2f2', '#c4c4c4', '#969696', '#6c6c6c', '#464646'];
    const off = i => mode === 'stair' ? i : mode === 'rstair' ? n - 1 - i : mode === 'custom' ? [3, 0, 2, 4, 1][i] : 0;
    const R = (x, y, w, h, c) => w > 0 && h > 0 ? `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}"/>` : '';
    let r = '';
    const lines = Array.from({ length: n }, (_, i) => ({ i, o: off(i), c: shades[i] }));
    for (const { i, o, c } of lines) r += R(i, o, 1, W - 2 * o, c);
    for (const { i, o, c } of lines) r += R(o, i, W - 2 * o, 1, c);
    for (const { i, o, c } of lines) r += R(W - 1 - i, o, 1, W - 2 * o, c);
    for (const { i, o, c } of lines) r += R(o, W - 1 - i, W - 2 * o, 1, c);
    return `<svg viewBox="0 0 ${W} ${W}" width="28" height="28" shape-rendering="crispEdges" aria-hidden="true">${r}</svg>`;
  }
  const ged = $('#gedit');
  ged.innerHTML = `
    <div class="ghead"><h3>Gradient editor</h3><button class="gbtn" id="g-close" title="Close the editor (your changes are already in the file)">Done</button></div>
    <div class="gname" id="g-name"></div>
    <div class="gnote" id="g-note" hidden></div>
    <div class="gf"><span class="lbl">Sides</span><label class="tog" title="One gradient for all four sides"><input type="checkbox" id="g-link"> Link sides</label></div>
    <div class="seg gsides" id="g-sides" role="tablist" aria-label="Side">${Gradient.SIDES.map(k => `<button data-side="${k}" role="tab">${SIDE_LABEL[k]}</button>`).join('')}</div>
    <div class="gf"><span class="lbl">Method</span><select id="g-method"><option value="smooth">Smooth</option><option value="stripes">Stripes</option></select>
      <button class="gbtn" id="g-rev" title="Flip the gradient">Reverse</button></div>
    <div class="gf"><span class="lbl">Thickness</span><input type="range" id="g-n" min="1" max="${Gradient.MAX_SLIDER}" step="1" aria-label="Thickness (strips)">
      <input class="num" type="number" id="g-nn" min="1" max="256" step="1" aria-label="Thickness (strips)"><span class="muted">strips</span></div>
    <div class="gtrack" id="g-track" title="Click to add a stop. Drag a stop to move it, or down off the bar to remove it (or select it and press Delete). Drag a diamond to move the midpoint.">
      <div class="gstrips" id="g-strips" title="The strips that are written, outer edge first"></div>
      <div class="gbar" id="g-bar"></div>
      <div class="gstops" id="g-stops"></div>
    </div>
    <div class="gf"><span class="lbl" id="g-loclbl">Location</span><input class="num" type="number" id="g-loc" min="0" max="100" step="0.1"><span class="muted">%</span>
      <button class="gbtn icon" id="g-del" title="Delete the selected stop" aria-label="Delete the selected stop">🗑</button></div>
    <div class="gf gstopcol"><span class="lbl">Color</span><div class="gcombo">${comboHtml('g-col', 'Stop color: type to search colors, or enter R G B A', 'R G B A')}</div>
      <button class="gswatch" id="g-pick" title="Pick a color, with alpha" aria-label="Pick a color, with alpha" aria-haspopup="dialog" aria-expanded="false"><i></i></button></div>
    <div class="cpick" id="g-cpick" hidden role="dialog" aria-label="Color picker">
      <div class="cp-sv" id="cp-sv"><div class="cp-h"></div><div class="cp-dot" id="cp-dot"></div></div>
      <input type="range" class="cp-hue" id="cp-hue" min="0" max="360" step="1" aria-label="Hue">
      <input type="range" class="cp-alpha" id="cp-alpha" min="0" max="255" step="1" aria-label="Alpha">
      <div class="cp-nums">${['R', 'G', 'B', 'A'].map((l, i) => `<label><input class="num" type="number" min="0" max="255" step="1" data-ch="${i}" aria-label="${l}"><span class="lbl">${l}</span></label>`).join('')}</div>
    </div>
    <div class="gf"><span class="lbl">Offsets</span><div class="seg icons" id="g-off" role="radiogroup" aria-label="Offsets">${OFFSET_MODES.map(([v, l]) => `<button data-off="${v}" role="radio" title="${l}" aria-label="${l}">${offsetIcon(v)}</button>`).join('')}</div><span class="muted" id="g-offname"></span></div>
    <div class="gf"><span class="lbl">Inset</span><label class="tog" title="One inset for all four sides"><input type="checkbox" id="g-ilink"> Link</label></div>
    <div id="g-inset"></div>
    <details class="gdetails" id="g-details"><summary>Strip colors and offsets</summary><table class="glines" id="g-lines"></table></details>`;

  const G = () => S.edit && Gradient.groupFor(S.edit.model, S.edit.side);
  const selStop = () => { const g = G(); return g && S.edit.sel.kind === 'stop' ? g.stops[S.edit.sel.i] : null; };

  function openEditor(name) {
    const sc = S.scheme;
    if (!sc) return;
    const { m } = sc.borderEntry(name);
    const b = sc.border(name);
    if (!m || !m.block || !b || b.kind !== 'lines' || m.node.file.virtual) return;
    const saved = Gradient.readComment(m.node.file.text, m.node.keyS);
    S.edit = { name: m.key, fsPath: m.node.file.fsPath, model: saved || Gradient.fromBorder(b), side: 'left', sel: { kind: 'stop', i: 0 }, dirty: false, sentAt: 0, fromComment: !!saved, failed: '' };
    ged.hidden = false;
    updateEditor(); render();
    ged.scrollIntoView({ block: 'nearest' });
  }
  function closeEditor() { flushApply(); S.edit = null; ged.hidden = true; render(); }

  // a new scheme from the host (often our own edit coming back): follow the
  // border's file, and check the file still says what the editor would write
  function syncEditor() {
    const { m } = S.scheme.borderEntry(S.edit.name);
    if (m && m.block && !m.node.file.virtual) { S.edit.fsPath = m.node.file.fsPath; S.edit.name = m.key; S.edit.missing = false; S.edit.failed = ''; }
    else S.edit.missing = true;
    updateEditor();
  }

  // every change: redraw, and write it into the file
  function change() {
    S.edit.dirty = true; S.edit.failed = '';
    updateEditor(); render(); scheduleApply();
  }
  let applyTimer = 0;
  function scheduleApply() { if (!applyTimer) applyTimer = setTimeout(flushApply, 40); }
  function flushApply() {
    clearTimeout(applyTimer); applyTimer = 0;
    if (!S.edit || !S.edit.dirty || S.edit.missing) return;
    const colors = {};
    for (const g of Object.values(S.edit.model.groups)) for (const st of g.stops) { const c = resolveRgba(st.color); if (c) colors[st.color] = c; }
    S.edit.sentAt = Date.now();
    vscode.postMessage({ type: 'editBorder', fsPath: S.edit.fsPath, name: S.edit.name, model: Gradient.clone(S.edit.model), colors });
  }

  const hex = c => '#' + c.slice(0, 3).map(v => Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, '0')).join('');
  const gradCss = g => {
    const pts = [];
    for (let t = 0; t <= 100; t += 0.5) pts.push(`${rgbaCss(Gradient.sample(g, t, resolveRgba).rgba)} ${t}%`);
    return `linear-gradient(to right, ${pts.join(',')})`;
  };
  const setVal = (el, v) => { if (document.activeElement !== el) el.value = v; };

  function updateEditor() {
    const E = S.edit;
    queueFit();
    if (!E) { ged.hidden = true; return; }
    const g = G(), M = E.model, sc = S.scheme;
    if (E.sel.kind === 'stop' && !g.stops[E.sel.i]) E.sel = { kind: 'stop', i: 0 };
    if (E.sel.kind === 'mid' && !g.stops[E.sel.i]) E.sel = { kind: 'stop', i: 0 };
    // which border, and where
    const ent = sc && sc.borderEntry(E.name).m;
    $('#g-name').innerHTML = `<b>${esc(E.name)}</b> ${ent && ent.block ? loc(ent.node) : ''}`;
    // notes
    let note = '';
    const b = sc && sc.border(E.name);
    const pending = Date.now() - E.sentAt < 1500 || applyTimer;
    if (E.failed) note = esc(E.failed);
    else if (E.missing) note = `${esc(E.name)} isn't defined any more, so changes aren't written.`;
    else if (b && b.kind === 'lines' && (E.fromComment || E.dirty) && !pending && !Gradient.matches(M, b, resolveRgba))
      note = `The border in the file doesn't match these settings, so it was probably edited by hand. Any change here overwrites it. <a href="#" id="g-fromfile">Start from the file's lines</a>`;
    const ne = $('#g-note'); ne.hidden = !note; ne.innerHTML = note;
    // sides
    $('#g-link').checked = M.link;
    $('#g-sides').hidden = M.link;
    document.querySelectorAll('#g-sides [data-side]').forEach(bt => { const on = bt.dataset.side === E.side; bt.classList.toggle('on', on); bt.setAttribute('aria-selected', on); });
    // method and thickness
    setVal($('#g-method'), g.method);
    const nr = $('#g-n'); nr.max = Math.max(Gradient.MAX_SLIDER, g.n); setVal(nr, g.n);
    setVal($('#g-nn'), g.n);
    // the bar, with a tick where each strip samples it
    const ticks = Array.from({ length: g.n }, (_, i) => `<i style="left:${g.n === 1 ? 0 : i / (g.n - 1) * 100}%"></i>`).join('');
    $('#g-bar').innerHTML = `<div class="gfill" style="background:${gradCss(g)}"></div><div class="gticks">${ticks}</div>`;
    const st = Gradient.sortedStops(g);
    let html = '';
    st.forEach((s, k) => {
      const c = resolveRgba(s.color);
      const sel = E.sel.kind === 'stop' && E.sel.i === s.i;
      html += `<div class="gstop${sel ? ' sel' : ''}${E.removing === s.i ? ' rm' : ''}${c ? '' : ' bad'}" data-stop="${s.i}" style="left:${s.at}%" title="${esc(s.color)} at ${s.at}%"><i style="background:${c ? rgbaCss(c) : 'transparent'}"></i></div>`;
      const nx = st[k + 1];
      // midpoints show beside the selected stop, as in Photoshop, or when one is picked
      const near = (E.sel.kind === 'stop' && (E.sel.i === s.i || (nx && E.sel.i === nx.i))) || (E.sel.kind === 'mid' && E.sel.i === s.i);
      if (nx && nx.at > s.at && near) html += `<div class="gmid${E.sel.kind === 'mid' && E.sel.i === s.i ? ' sel' : ''}" data-mid="${s.i}" style="left:${s.at + (nx.at - s.at) * s.mid / 100}%" title="Midpoint ${s.mid}%"></div>`;
    });
    $('#g-stops').innerHTML = html;
    // the selected stop or midpoint
    const ss = selStop();
    $('#g-loclbl').textContent = E.sel.kind === 'mid' ? 'Midpoint' : 'Location';
    setVal($('#g-loc'), E.sel.kind === 'mid' ? g.stops[E.sel.i].mid : ss ? ss.at : '');
    $('#g-del').disabled = !ss || g.stops.length <= 2;
    $('.gstopcol').classList.toggle('dim', !ss);
    if (!ss) closePicker();
    gcombo.sync();
    const sc0 = ss ? resolveRgba(ss.color) : null;
    $('#g-col').classList.toggle('bad', !!ss && !sc0);
    $('#g-pick i').style.background = sc0 ? rgbaCss(sc0) : 'transparent';
    if (sc0 && !$('#g-cpick').hidden) syncPicker(sc0);
    // offsets and inset
    document.querySelectorAll('#g-off [data-off]').forEach(bt => { const on = bt.dataset.off === g.offsetMode; bt.classList.toggle('on', on); bt.setAttribute('aria-checked', on); });
    $('#g-offname').textContent = (OFFSET_MODES.find(o => o[0] === g.offsetMode) || [, ''])[1];
    $('#g-ilink').checked = M.insetLink;
    const maxN = Math.max(...Object.values(M.groups).map(x => x.n));
    const imax = Math.max(1, maxN, ...M.inset);
    const ins = $('#g-inset');
    const rows = M.insetLink ? [['All', 0]] : INSET_LABEL.map((l, i) => [l, i]);
    if (ins.dataset.shape !== String(M.insetLink) || !ins.contains(document.activeElement)) {
      ins.dataset.shape = String(M.insetLink);
      ins.innerHTML = rows.map(([l, i]) => `<div class="gf gin"><span class="lbl">${l}</span><input type="range" min="0" max="${imax}" step="1" value="${M.inset[i]}" data-in="${i}" aria-label="Inset ${l}"><input class="num" type="number" min="0" step="1" value="${M.inset[i]}" data-in="${i}" aria-label="Inset ${l}"></div>`).join('');
    } else ins.querySelectorAll('[data-in]').forEach(el => { if (el.type === 'range') el.max = imax; setVal(el, M.inset[+el.dataset.in]); });
    // what gets written: each strip, its color and its offset
    const lines = Gradient.linesFor(g, resolveRgba);
    $('#g-strips').innerHTML = lines.map((l, i) => `<i style="background:${rgbaCss(l.rgba)}" title="${i + 1}: ${esc(l.ref)}"></i>`).join('');
    const tb = $('#g-lines');
    if (!tb.contains(document.activeElement)) {
      const custom = g.offsetMode === 'custom';
      tb.innerHTML = `<tr><th>#</th><th>color</th><th>offset</th></tr>` + lines.map((l, i) => `<tr><td class="muted">${i + 1}</td>
        <td><span class="line">${sw(l.rgba)}<code class="${l.stop >= 0 ? 'named' : ''}">${esc(l.ref)}</code></span></td>
        <td>${custom ? `<input class="num sm" type="number" step="1" value="${l.start}" data-ci="${i}" data-k="0" aria-label="Line ${i + 1} offset start"> <input class="num sm" type="number" step="1" value="${l.end}" data-ci="${i}" data-k="1" aria-label="Line ${i + 1} offset end">` : `<code>${l.offset}</code>`}</td></tr>`).join('');
    }
  }

  // ---- editor controls ----
  $('#g-close').addEventListener('click', closeEditor);
  ged.addEventListener('click', e => {
    if (e.target.id === 'g-fromfile') {
      e.preventDefault();
      const b = S.scheme.border(S.edit.name);
      if (b && b.kind === 'lines') { S.edit.model = Gradient.fromBorder(b); S.edit.fromComment = false; S.edit.dirty = false; S.edit.sel = { kind: 'stop', i: 0 }; updateEditor(); render(); }
      return;
    }
    const a = e.target.closest('[data-file]');
    if (a) { e.preventDefault(); e.stopPropagation(); vscode.postMessage({ type: 'open', fsPath: a.dataset.file, offset: +a.dataset.off || 0 }); }
  });
  $('#g-link').addEventListener('change', e => {
    const M = S.edit.model;
    // linking copies the side being shown to every side; unlinking starts each side from the shared one
    if (e.target.checked) M.groups = { all: Gradient.clone(M.groups[S.edit.side]) };
    else M.groups = Object.fromEntries(Gradient.SIDES.map(k => [k, Gradient.clone(M.groups.all)]));
    M.link = e.target.checked;
    change();
  });
  $('#g-sides').addEventListener('click', e => {
    const bt = e.target.closest('[data-side]');
    if (!bt) return;
    S.edit.side = bt.dataset.side; S.edit.sel = { kind: 'stop', i: 0 };
    updateEditor();
  });
  $('#g-method').addEventListener('change', e => { G().method = e.target.value; change(); });
  $('#g-rev').addEventListener('click', () => {
    const g = G(), st = Gradient.sortedStops(g);
    // mirror the stops; each midpoint moves to the segment it now sits in
    const mids = st.map(s => s.mid);
    g.stops = st.reverse().map((s, k) => ({ at: Math.round((100 - s.at) * 10) / 10, color: s.color, mid: k < mids.length - 1 ? 100 - mids[mids.length - 2 - k] : 50 }));
    S.edit.sel = { kind: 'stop', i: 0 };
    change();
  });
  const setN = v => {
    const g = G();
    v = Math.max(1, Math.min(256, Math.round(+v)));
    if (!(v >= 1) || v === g.n) return;
    if (g.offsetMode === 'custom') { while (g.custom.length < v) g.custom.push([0, 0]); g.custom.length = v; }
    g.n = v; change();
  };
  $('#g-n').addEventListener('input', e => setN(e.target.value));
  $('#g-nn').addEventListener('input', e => setN(e.target.value));
  $('#g-nn').addEventListener('blur', e => { e.target.value = G().n; });
  $('#g-loc').addEventListener('input', e => {
    const g = G(), v = +e.target.value;
    if (e.target.value === '' || isNaN(v)) return;
    if (S.edit.sel.kind === 'mid') g.stops[S.edit.sel.i].mid = Math.max(5, Math.min(95, v));
    else { const s = selStop(); if (!s) return; s.at = Math.max(0, Math.min(100, v)); }
    change();
  });
  const delStop = () => {
    const g = G();
    if (S.edit.sel.kind !== 'stop' || g.stops.length <= 2) return;
    g.stops.splice(S.edit.sel.i, 1);
    S.edit.sel = { kind: 'stop', i: 0 };
    change();
  };
  $('#g-del').addEventListener('click', delStop);
  const gcombo = combo($('.gstopcol'), {
    names: () => S.colorNames || [], free: true, none: 'Keep the current color',
    meta: n => { const c = S.scheme.colors.get(n.toLowerCase()); return c ? c.value : ''; },
    swatch: n => sw(resolveRgba(n)),
    get: () => { const s = selStop(); return s ? s.color : ''; },
    set: v => { const s = selStop(); v = v.trim(); if (!s || !v || v === s.color) return; const m = S.scheme && S.scheme.colors.get(v.toLowerCase()); s.color = m ? m.key : v; change(); },
  });
  // the color picker and alpha make the stop a raw R G B A
  const setRgba = f => { const s = selStop(); if (!s) return; const c = (resolveRgba(s.color) || [255, 255, 255, 255]).slice(); f(c); s.color = c.join(' '); change(); };
  // ---- the RGBA color picker: saturation/value square, hue and alpha ----
  // HSV is kept while it's open, so dragging through grey doesn't lose the hue
  const cp = { h: 0, s: 0, v: 1, a: 255 };
  function rgb2hsv([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = 0;
    if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: (h * 60 + 360) % 360, s: mx ? d / mx : 0, v: mx };
  }
  function hsv2rgb(h, s, v) {
    const f = n => { const k = (n + h / 60) % 6; return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255); };
    return [f(5), f(3), f(1)];
  }
  const pickerRgba = () => hsv2rgb(cp.h, cp.s, cp.v).concat(cp.a);
  function drawPicker() {
    const rgb = hsv2rgb(cp.h, cp.s, cp.v);
    $('#cp-sv').style.background = `hsl(${cp.h} 100% 50%)`;
    Object.assign($('#cp-dot').style, { left: cp.s * 100 + '%', top: (1 - cp.v) * 100 + '%', background: `rgb(${rgb.join(',')})` });
    $('#cp-alpha').style.setProperty('--c', `rgb(${rgb.join(',')})`);
    setVal($('#cp-hue'), Math.round(cp.h)); setVal($('#cp-alpha'), cp.a);
    pickerRgba().forEach((v, i) => setVal($(`#g-cpick [data-ch="${i}"]`), v));
  }
  // the stop changed elsewhere (typed, picked from the list): follow it unless it's the color we just set
  function syncPicker(c) {
    if (c.join(' ') === pickerRgba().join(' ')) return;
    const hsv = rgb2hsv(c);
    cp.s = hsv.s; cp.v = hsv.v; cp.a = c[3];
    if (hsv.s > 0 && hsv.v > 0) cp.h = hsv.h;
    drawPicker();
  }
  const fromPicker = () => { drawPicker(); setRgba(c => { const n = pickerRgba(); for (let i = 0; i < 4; i++) c[i] = n[i]; }); };
  function openPicker() {
    const s = selStop(); if (!s) return;
    queueFit();
    $('#g-cpick').hidden = false; $('#g-pick').setAttribute('aria-expanded', 'true');
    cp.h = 0; syncPicker((resolveRgba(s.color) || [255, 255, 255, 255]).slice()); drawPicker();
  }
  function closePicker() { const p = $('#g-cpick'); if (p.hidden) return; p.hidden = true; $('#g-pick').setAttribute('aria-expanded', 'false'); }
  $('#g-pick').addEventListener('click', () => { if ($('#g-cpick').hidden) openPicker(); else closePicker(); });
  document.addEventListener('pointerdown', e => { if (!e.target.closest('#g-cpick, #g-pick')) closePicker(); });
  $('#g-cpick').addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closePicker(); $('#g-pick').focus(); } });
  const sv = $('#cp-sv');
  sv.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault(); sv.setPointerCapture(e.pointerId);
    const at = ev => {
      const r = sv.getBoundingClientRect();
      cp.s = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
      cp.v = 1 - Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height));
      fromPicker();
    };
    at(e);
    const up = () => { sv.removeEventListener('pointermove', at); sv.removeEventListener('pointerup', up); sv.removeEventListener('lostpointercapture', up); };
    sv.addEventListener('pointermove', at); sv.addEventListener('pointerup', up); sv.addEventListener('lostpointercapture', up);
  });
  $('#cp-hue').addEventListener('input', e => { cp.h = +e.target.value; fromPicker(); });
  $('#cp-alpha').addEventListener('input', e => { cp.a = +e.target.value; fromPicker(); });
  $('#g-cpick').addEventListener('input', e => {
    const el = e.target.closest('[data-ch]');
    if (!el || el.value === '') return;
    const v = Math.max(0, Math.min(255, Math.round(+el.value) || 0)), c = pickerRgba();
    c[+el.dataset.ch] = v;
    const hsv = rgb2hsv(c);
    cp.s = hsv.s; cp.v = hsv.v; cp.a = c[3]; if (hsv.s > 0 && hsv.v > 0) cp.h = hsv.h;
    fromPicker();
  });
  $('#g-off').addEventListener('click', e => {
    const bt = e.target.closest('[data-off]'), g = G();
    if (!bt || bt.dataset.off === g.offsetMode) return;
    // custom starts from what the previous method wrote, and opens the strip table to edit it in
    if (bt.dataset.off === 'custom') { g.custom = Gradient.offsetsFor(g); $('#g-details').open = true; }
    g.offsetMode = bt.dataset.off; change();
  });
  $('#g-lines').addEventListener('change', e => {
    const el = e.target.closest('[data-ci]');
    if (!el) return;
    const g = G(), i = +el.dataset.ci, k = +el.dataset.k, v = Math.round(+el.value) || 0;
    while (g.custom.length < g.n) g.custom.push([0, 0]);
    g.custom[i][k] = v; change();
  });
  $('#g-ilink').addEventListener('change', e => {
    const M = S.edit.model;
    M.insetLink = e.target.checked;
    if (M.insetLink) M.inset = [0, 1, 2, 3].map(() => M.inset[0]);
    change();
  });
  $('#g-inset').addEventListener('input', e => {
    const el = e.target.closest('[data-in]');
    if (!el || el.value === '') return;
    const M = S.edit.model, v = Math.max(0, Math.round(+el.value) || 0);
    if (M.insetLink) M.inset = [v, v, v, v]; else M.inset[+el.dataset.in] = v;
    change();
  });

  // ---- the bar: add, drag and remove stops; drag midpoints ----
  const track = $('#g-track');
  track.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !S.edit) return;
    e.preventDefault();
    track.focus({ preventScroll: true }); // so Delete and the arrow keys act on the stop
    const g = G(), r = $('#g-bar').getBoundingClientRect();
    const pct = x => Math.round(Math.max(0, Math.min(100, (x - r.left) / r.width * 100)) * 10) / 10;
    const hitStop = e.target.closest('[data-stop]'), hitMid = e.target.closest('[data-mid]');
    let drag;
    if (hitMid) { S.edit.sel = { kind: 'mid', i: +hitMid.dataset.mid }; drag = 'mid'; }
    else if (hitStop) { S.edit.sel = { kind: 'stop', i: +hitStop.dataset.stop }; drag = 'stop'; }
    else {
      // a click on the bar adds a stop with the color the gradient has there
      const at = pct(e.clientX), smp = Gradient.sample(g, at, resolveRgba);
      g.stops.push({ at, color: smp.stop >= 0 ? g.stops[smp.stop].color : smp.rgba.join(' '), mid: 50 });
      S.edit.sel = { kind: 'stop', i: g.stops.length - 1 }; drag = 'stop';
      change();
    }
    updateEditor();
    track.setPointerCapture(e.pointerId);
    const bottom = track.getBoundingClientRect().bottom;
    const move = ev => {
      const i = S.edit.sel.i;
      if (drag === 'mid') {
        const st = Gradient.sortedStops(g), k = st.findIndex(s => s.i === i), a = st[k], b = st[k + 1];
        if (!b || b.at <= a.at) return;
        const mid = Math.round(Math.max(5, Math.min(95, (pct(ev.clientX) - a.at) / (b.at - a.at) * 100)) * 10) / 10;
        if (mid !== g.stops[i].mid) { g.stops[i].mid = mid; change(); }
        return;
      }
      // dragged well below the bar: it goes when released
      const rm = g.stops.length > 2 && ev.clientY > bottom + 24;
      if (rm !== (S.edit.removing === i)) { S.edit.removing = rm ? i : null; updateEditor(); }
      const at = pct(ev.clientX);
      if (!rm && at !== g.stops[i].at) { g.stops[i].at = at; change(); }
    };
    const up = () => {
      track.removeEventListener('pointermove', move); track.removeEventListener('pointerup', up); track.removeEventListener('lostpointercapture', up);
      if (S.edit && S.edit.removing != null) { S.edit.removing = null; delStop(); }
    };
    track.addEventListener('pointermove', move); track.addEventListener('pointerup', up); track.addEventListener('lostpointercapture', up);
  });
  // Delete removes the selected stop while the bar has the focus
  track.tabIndex = 0;
  track.addEventListener('keydown', e => {
    if (!S.edit) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); delStop(); }
    else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && S.edit.sel.kind === 'stop') {
      e.preventDefault();
      const s = selStop(), d = (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1);
      if (s) { s.at = Math.max(0, Math.min(100, Math.round((s.at + d) * 10) / 10)); change(); }
    }
  });

  // Delete also removes it with the focus anywhere but a text field
  document.addEventListener('keydown', e => {
    if (!S.edit || e.key !== 'Delete' || S.edit.sel.kind !== 'stop') return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !/^(range|checkbox|radio|color)$/.test(t.type))) return;
    e.preventDefault(); delStop();
  });

  // ---------- the side panel's width ----------
  let fitQueued = false;
  function queueFit() { if (fitQueued) return; fitQueued = true; requestAnimationFrame(() => { fitQueued = false; if (!S.resizingSide) applySideW(); }); }
  // The width you dragged it to, grown when something inside wouldn't fit, so
  // it never needs scrolling sideways
  const applySideW = () => {
    S.sideW = Math.round(Math.max(300, Math.min(S.sideW, window.innerWidth - 200)));
    const main = $('#bmain'), side = $('#side');
    main.style.setProperty('--sidew', S.sideW + 'px');
    const over = side.scrollWidth - side.clientWidth;
    if (over > 0) main.style.setProperty('--sidew', Math.min(S.sideW + over + 2, Math.max(S.sideW, window.innerWidth - 120)) + 'px');
  };
  applySideW();
  window.addEventListener('resize', applySideW);
  const split = $('#split');
  split.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    split.setPointerCapture(e.pointerId);
    const x0 = e.clientX, w0 = parseFloat($('#bmain').style.getPropertyValue('--sidew')) || S.sideW;
    document.body.classList.add('pv-resizing', 'rs-ew');
    const move = ev => { S.sideW = w0 - (ev.clientX - x0); applySideW(); };
    const up = () => {
      split.removeEventListener('pointermove', move); split.removeEventListener('pointerup', up); split.removeEventListener('lostpointercapture', up);
      document.body.classList.remove('pv-resizing', 'rs-ew'); persist();
    };
    split.addEventListener('pointermove', move); split.addEventListener('pointerup', up); split.addEventListener('lostpointercapture', up);
  });
  split.addEventListener('dblclick', () => { S.sideW = 380; applySideW(); persist(); });

  // ---------- the text preview ----------
  // A label in the area the panel's contents paint in (the panel less the
  // border's inset), in a font from the scheme being previewed
  function textFontCss(ft) {
    const F = window.Fonts;
    if (!ft) return 'font-family:Tahoma,sans-serif;font-size:13px;line-height:16px;';
    // ClientScheme fonts scale on the HUD's 480-line base; SourceScheme fonts on 1080
    const tall = Math.floor(ft.tall * S.yres / (S.kind === 'source' ? 1080 : 480) + 1e-6), ratio = F.ratioFor(ft.name);
    const w = ft.weight <= 0 ? 400 : Math.max(100, Math.min(900, Math.round(ft.weight / 100) * 100));
    const sh = [];
    if (ft.outline) for (const [x, y] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) sh.push(`${x}px ${y}px 0 #000`);
    if (ft.dropshadow) sh.push('1px 1px 0 #000');
    if (ft.blur) sh.push(`0 0 ${ft.blur}px currentColor`);
    return `font-family:${F.cssFamily(ft.name)};font-size:${(tall * ratio).toFixed(2)}px;line-height:${tall}px;font-weight:${w};font-style:${ft.italic ? 'italic' : 'normal'};` +
      `text-decoration:${[ft.underline && 'underline', ft.strikeout && 'line-through'].filter(Boolean).join(' ') || 'none'};text-shadow:${sh.join(',') || 'none'};` + (ft.antialias ? '' : '-webkit-font-smoothing:none;');
  }
  function renderText(b) {
    const el = $('#btext'), T = S.text, sc = S.scheme;
    el.hidden = !T.on || !sc;
    $('#x-on').checked = T.on;
    $('#tcard').classList.toggle('dim', !T.on);
    document.querySelectorAll('#x-align [data-a]').forEach(bt => { const on = bt.dataset.a === T.align; bt.classList.toggle('on', on); bt.setAttribute('aria-checked', on); });
    if (document.activeElement !== $('#x-str')) $('#x-str').value = T.str;
    if (!sc) return;
    const [l, t, r, bt] = b ? b.inset : [0, 0, 0, 0];
    const ft = T.font ? sc.font(T.font, S.yres) : null;
    const col = resolveRgba(T.color);
    el.style.cssText = `left:${l}px;top:${t}px;right:${r}px;bottom:${bt}px;justify-content:${{ west: 'flex-start', center: 'center', east: 'flex-end' }[T.align] || 'center'};color:${col ? rgbaCss(col) : '#fff'};` + textFontCss(ft);
    el.textContent = T.str;
    $('#x-font').classList.toggle('bad', !!T.font && !ft);
    $('#x-col').classList.toggle('bad', !col);
    const info = $('#x-info');
    if (!T.font) info.textContent = '';
    else if (!ft) info.innerHTML = `<span class="bad">${esc(T.font)} isn't in this scheme's Fonts</span>`;
    else {
      const st = window.Fonts.status(ft.name), tall = Math.floor(ft.tall * S.yres / (S.kind === 'source' ? 1080 : 480) + 1e-6);
      info.innerHTML = `${esc(ft.name || '(no name)')}, tall ${ft.tall} (${tall}px at ${S.yres}p)${st === 'missing' ? ' <span class="bad">not in the HUD or installed, so a stand-in is used</span>' : st === 'system' ? ' <span class="muted">installed font</span>' : ''}`;
    }
  }
  $('#x-on').addEventListener('change', e => { S.text.on = e.target.checked; persist(); render(); });
  $('#x-str').addEventListener('input', e => { S.text.str = e.target.value; persist(); render(); });
  $('#x-align').addEventListener('click', e => { const bt = e.target.closest('[data-a]'); if (!bt) return; S.text.align = bt.dataset.a; persist(); render(); });
  combos.push(combo($('.fcombo'), {
    names: () => S.fontNames || [], free: true, none: 'No font (the game\'s default)',
    meta: n => { const ft = S.scheme && S.scheme.font(n, S.yres); return ft ? `${ft.name} ${ft.tall}` : ''; },
    get: () => S.text.font, set: v => { v = v.trim(); const m = S.scheme && S.scheme.fonts.get(v.toLowerCase()); S.text.font = m ? m.key : v; persist(); render(); },
  }));
  combos.push(combo($('.xcombo'), {
    names: () => S.colorNames || [], free: true, none: 'White',
    meta: n => { const c = S.scheme.colors.get(n.toLowerCase()); return c ? c.value : ''; },
    swatch: n => sw(resolveRgba(n)),
    get: () => S.text.color, set: v => { S.text.color = v.trim() || '255 255 255 255'; persist(); render(); },
  }));

  // ---------- toolbar and size ----------
  $('#t-slots').addEventListener('change', e => {
    S.slotsOn = e.target.checked; S.hover = S.down = false;
    if (!S.slotsOn) S.target = 0;
    persist(); render();
  });
  $('#t-inset').addEventListener('change', e => { S.showInset = e.target.checked; persist(); render(); });
  $('#t-zoom').addEventListener('change', e => { S.zoom = +e.target.value; persist(); render(); });
  for (const [id, k] of [['#t-wide', 0], ['#t-tall', 1]]) {
    const input = $(id);
    input.addEventListener('input', () => {
      const v = Math.round(+input.value);
      if (!(v >= 1)) return;
      S.size[k] = v; persist(); render();
    });
    input.addEventListener('blur', () => { input.value = S.size[k]; });
  }
  // Ctrl + scroll (or a trackpad pinch) zooms smoothly around the pointer, as
  // the SourceScheme preview does
  function zoomAround(z1, clientX, clientY) {
    const wrap = $('#stagewrap'), z0 = S.zoom;
    z1 = Math.round(Math.max(0.25, Math.min(8, z1)) * 100) / 100;
    if (z1 === z0) return;
    const r = wrap.getBoundingClientRect();
    const mx = clientX - r.left, my = clientY - r.top;
    const cx = (wrap.scrollLeft + mx) / z0, cy = (wrap.scrollTop + my) / z0;
    S.zoom = z1; persist(); render();
    wrap.scrollLeft = cx * z1 - mx; wrap.scrollTop = cy * z1 - my;
  }
  $('#stagewrap').addEventListener('wheel', e => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomAround(S.zoom * Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) * 0.002), e.clientX, e.clientY);
  }, { passive: false });

  // ---------- the panel: hover is armed, pressed is selected (slots only) ----------
  const panel = $('#panel');
  // the resize grip isn't part of the button, so it doesn't arm it
  // Once the mouse has been over the panel it acts like the real button: leaving
  // it shows the default border, not the state picked in the side panel
  const setHover = h => {
    if (h === S.hover) return;
    S.hover = h;
    if (h && S.slotsOn && S.target !== 0) { S.target = 0; persist(); }
    if (!S.down && S.slotsOn) render();
  };
  panel.addEventListener('pointerover', e => setHover(!S.resizing && !e.target.closest('#grip')));
  panel.addEventListener('pointerleave', () => setHover(false));
  panel.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('#grip') || !S.slotsOn) return;
    e.preventDefault();
    panel.setPointerCapture(e.pointerId);
    S.down = true; render();
  });
  const release = () => { if (!S.down) return; S.down = false; render(); };
  panel.addEventListener('pointerup', release);
  panel.addEventListener('pointercancel', release);
  panel.addEventListener('lostpointercapture', release);

  // drag the bottom-right corner to change wide and tall
  const grip = $('#grip');
  grip.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    grip.setPointerCapture(e.pointerId);
    const x0 = e.clientX, y0 = e.clientY, [w0, h0] = S.size;
    const per = S.zoom * scale(); // client pixels per HUD unit
    S.resizing = true; S.hover = false;
    document.body.classList.add('pv-resizing', 'rs-se');
    const move = ev => {
      const w = Math.max(1, Math.round(w0 + (ev.clientX - x0) / per)), h = Math.max(1, Math.round(h0 + (ev.clientY - y0) / per));
      if (w === S.size[0] && h === S.size[1]) return;
      S.size = [w, h]; render();
    };
    const up = () => {
      grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('lostpointercapture', up);
      document.body.classList.remove('pv-resizing', 'rs-se');
      S.resizing = false;
      persist(); render();
    };
    grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('lostpointercapture', up);
  });
  grip.addEventListener('dblclick', e => { e.stopPropagation(); S.size = DEFAULT_SIZE.slice(); persist(); render(); });

  $('#side').addEventListener('click', e => {
    const eb = e.target.closest('[data-edit]');
    if (eb) { e.preventDefault(); openEditor(eb.dataset.edit); return; }
    const a = e.target.closest('[data-file]');
    if (a) { e.preventDefault(); if (a.dataset.file) vscode.postMessage({ type: 'open', fsPath: a.dataset.file, offset: +a.dataset.off || 0 }); }
  });

  render();
  vscode.postMessage({ type: 'ready' });
})();
