// Canvas timeline: ruler, chapters, picture lane, sound lane, cuts, suggestions, replacements, playhead.
(() => {
  // Row layout: normal, and a compact one for short screens (768-900 px tall).
  const ROWS = { normal: { ruler: [0, 24], chap: [24, 50], pic: [50, 122], snd: [122, 186] },
                 short: { ruler: [0, 24], chap: [24, 48], pic: [48, 96], snd: [96, 146] } };
  let R = ROWS.normal, H = 186;
  const setRows = short => { R = short ? ROWS.short : ROWS.normal; H = R.snd[1]; };
  // Colours come from the theme (CSS variables), read once per theme.
  let COL = null;
  const col = () => {
    if (COL) return COL;
    const cs = getComputedStyle(document.documentElement), v = n => cs.getPropertyValue(n).trim();
    return (COL = { bg: v('--tl-bg'), lane: v('--tl-lane'), grid: v('--tl-grid'), minor: v('--tl-minor'), text: v('--tl-text'),
      play: v('--playhead'), chapT: v('--chap-t'), accent: v('--accent') });
  };
  const isSel = id => (VC.ui.sel && VC.ui.sel.id === id) || (VC.ui.multi && VC.ui.multi.has(id));
  const repBox = () => { const h = Math.min(26, Math.round((R.pic[1] - R.pic[0]) * 0.36)); return [R.pic[1] - h - 6, h]; };
  const EDGE = 6;

  class Timeline {
    constructor(canvas, scroller, spacer) {
      this.c = canvas; this.sc = scroller; this.sp = spacer;
      this.g = canvas.getContext('2d');
      this.pps = 0.05; this.minPps = 0.05; this.maxPps = 240; // starts "fitted"
      this.static = document.createElement('canvas');
      this.dirty = true;
      this.hover = null;
      scroller.addEventListener('scroll', () => { this.dirty = true; this.draw(); });
      new ResizeObserver(() => this.resize()).observe(scroller);
      canvas.addEventListener('pointerdown', e => this.down(e));
      canvas.addEventListener('pointermove', e => this.move(e));
      canvas.addEventListener('dblclick', e => this.dbl(e));
      scroller.addEventListener('wheel', e => this.wheel(e), { passive: false });
    }
    get M() { return VC.M; }
    get W() { return this.sc.clientWidth; }
    get left() { return this.sc.scrollLeft / this.pps; }
    x(t) { return (t - this.left) * this.pps; }
    t(x) { return this.left + x / this.pps; }

    themeChanged() { COL = null; this.dirty = true; this.draw(); }
    resize() {
      setRows(document.body.classList.contains('short'));
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(100, this.W), h = H;
      for (const cv of [this.c, this.static]) { cv.width = w * dpr; cv.height = h * dpr; }
      this.c.style.width = w + 'px'; this.c.style.height = h + 'px';
      this.dpr = dpr;
      this.fitLimits();
      this.layout();
    }
    fitLimits() {
      if (!this.M.project || !(this.M.total > 0) || !(this.W > 30)) return;
      const wasFit = this.pps <= this.minPps + 1e-9; // "Fit all" stays fitted as clips are added or cut
      this.minPps = Math.min(this.maxPps, Math.max(0.005, (this.W - 30) / this.M.total));
      if (wasFit || this.pps < this.minPps) this.pps = this.minPps;
    }
    layout() {
      this.sp.style.width = Math.max(this.W, this.M.total * this.pps + 200) + 'px';
      this.dirty = true; this.draw();
    }
    setZoom(pps, anchorT) {
      const old = this.pps;
      this.pps = Math.min(this.maxPps, Math.max(this.minPps, pps));
      if (old === this.pps) return;
      const at = anchorT ?? VC.ui.t;
      const ax = this.x(at) * (1);
      this.layout();
      this.sc.scrollLeft = at * this.pps - Math.min(Math.max(ax, 0), this.W);
      VC.app.syncZoom();
    }
    fit() { this.fitLimits(); this.pps = this.minPps; this.layout(); this.sc.scrollLeft = 0; VC.app.syncZoom(); }
    ensureVisible(t) {
      const x = this.x(t);
      if (x < 0 || x > this.W - 40) this.sc.scrollLeft = Math.max(0, t * this.pps - this.W * 0.25);
    }

    // ---------- drawing ----------
    draw() {
      if (!this.dpr || !this.M.project) return;
      if (this.dirty) { this.drawStatic(); this.dirty = false; }
      const g = this.g, dpr = this.dpr;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, this.c.width, this.c.height);
      g.drawImage(this.static, 0, 0);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const x = Math.round(this.x(VC.ui.t)) + 0.5;
      g.fillStyle = col().play;
      g.fillRect(x - 0.5, 0, 2, H);
      g.beginPath(); g.moveTo(x - 6, 0); g.lineTo(x + 7, 0); g.lineTo(x + 0.5, 9); g.fill();
    }

    drawStatic() {
      const g = this.static.getContext('2d'), M = this.M, W = this.W, dpr = this.dpr;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      const C = col();
      g.fillStyle = C.bg; g.fillRect(0, 0, W, H);
      g.fillStyle = C.lane; g.fillRect(0, R.pic[0], W, R.snd[1] - R.pic[0]);
      g.strokeStyle = C.grid; g.lineWidth = 1;
      for (const y of [R.ruler[1], R.chap[1], R.pic[1]]) { g.beginPath(); g.moveTo(0, y + .5); g.lineTo(W, y + .5); g.stroke(); }
      const t0 = this.left, t1 = this.t(W);
      g.font = '10px "Cascadia Mono", Consolas, monospace';
      // ruler
      const steps = [1 / 30, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
      const step = steps.find(s => s * this.pps >= 90) || 3600;
      const minor = step / 5;
      g.fillStyle = C.minor;
      for (let t = Math.floor(t0 / minor) * minor; t <= t1; t += minor) g.fillRect(Math.round(this.x(t)), 18, 1, 6);
      g.fillStyle = C.text;
      for (let t = Math.floor(t0 / step) * step; t <= t1; t += step) {
        const x = Math.round(this.x(t));
        g.fillRect(x, 6, 1, 18);
        g.fillText(step < 1 ? VC.fmtPrecise(t) : VC.fmtHMS(t), x + 4, 14);
      }
      // clips (picture lane) + sound waveform
      for (const c of M.clipList) {
        const x0 = this.x(c.start), x1 = this.x(c.start + c.dur);
        if (x1 < 0 || x0 > W) continue;
        g.fillStyle = c.color;
        roundRect(g, x0 + 1, R.pic[0] + 6, Math.max(2, x1 - x0 - 2), R.pic[1] - R.pic[0] - 12, 5); g.fill();
        g.strokeStyle = 'rgba(255,255,255,.18)'; g.stroke();
        if (x1 - x0 > 60) {
          g.save(); g.beginPath(); g.rect(Math.max(0, x0) + 1, R.pic[0], Math.min(W, x1) - Math.max(0, x0) - 2, R.pic[1] - R.pic[0]); g.clip();
          g.fillStyle = '#fff'; g.font = '600 11px "Segoe UI", system-ui, sans-serif';
          const tx = Math.max(x0 + 8, 6);
          g.fillText(`${c.idx + 1}. ${c.m.name}`, tx, R.pic[0] + 22);
          g.globalAlpha = .85; g.font = '11px "Segoe UI", system-ui, sans-serif';
          if (R.pic[1] - R.pic[0] > 60) g.fillText(VC.fmtHMS(c.dur), tx, R.pic[0] + 37); g.restore();
        }
        this.drawWave(g, c.media, c.start, 0, c.start, c.start + c.dur, c.color, .6);
      }
      // replacements
      for (const r of M.project.replacements) {
        const c = M.clipById[r.clip]; if (!c) continue;
        const a = c.start + r.s, b = c.start + r.e, x0 = this.x(a), x1 = this.x(b);
        if (x1 < 0 || x0 > W) continue;
        const sel = isSel(r.id);
        const src = M.media[r.media];
        const label = (r.kind === 'sound' ? 'Sound: ' : r.kind === 'picture' ? 'Picture: ' : '') + (src ? src.name : '?');
        if (r.kind !== 'sound') {
          const [by, bh] = repBox();
          g.fillStyle = '#C0446E'; roundRect(g, x0, by, Math.max(4, x1 - x0), bh, 4); g.fill();
          g.strokeStyle = sel ? C.play : '#F2A5C0'; g.lineWidth = sel ? 2 : 1; g.stroke(); g.lineWidth = 1;
          this.label(g, label, x0, by + bh - 9, '#C0446E', x1);
        }
        if (r.kind !== 'picture') {
          g.fillStyle = C.lane; g.fillRect(x0, R.snd[0] + 1, x1 - x0, R.snd[1] - R.snd[0] - 2);
          this.drawWave(g, r.media, a, r.at, a, b, '#4FA394', 1);
          g.strokeStyle = sel ? C.play : '#A8E3D8'; g.lineWidth = sel ? 2 : 1;
          roundRect(g, x0, R.snd[0] + 3, Math.max(4, x1 - x0), R.snd[1] - R.snd[0] - 6, 4); g.stroke(); g.lineWidth = 1;
          this.label(g, label, x0, R.snd[0] + 14, '#2D6B60', x1);
        }
      }
      // suggestions
      g.setLineDash([4, 3]);
      for (const s of M.project.suggestions) {
        const c = M.clipById[s.clip]; if (!c) continue;
        const x0 = this.x(c.start + s.s), x1 = this.x(c.start + s.e);
        if (x1 < 0 || x0 > W) continue;
        const sel = isSel(s.id);
        g.fillStyle = sel ? 'rgba(245,165,36,.28)' : 'rgba(245,165,36,.14)';
        g.fillRect(x0, R.pic[0], Math.max(3, x1 - x0), H - R.pic[0]);
        g.strokeStyle = sel ? '#FFD08A' : '#F5A524'; g.strokeRect(x0 + .5, R.pic[0] + .5, Math.max(3, x1 - x0) - 1, H - R.pic[0] - 1);
      }
      g.setLineDash([]);
      // cuts
      for (const k of M.project.cuts) {
        const c = M.clipById[k.clip]; if (!c) continue;
        const x0 = this.x(c.start + k.s), x1 = this.x(c.start + k.e);
        if (x1 < 0 || x0 > W) continue;
        const w = Math.max(3, x1 - x0);
        g.fillStyle = 'rgba(255,107,107,.34)'; g.fillRect(x0, R.pic[0], w, H - R.pic[0]);
        g.save(); g.beginPath(); g.rect(x0, R.pic[0], w, H - R.pic[0]); g.clip();
        g.strokeStyle = 'rgba(255,107,107,.25)';
        for (let hx = x0 - H; hx < x0 + w; hx += 10) { g.beginPath(); g.moveTo(hx, H); g.lineTo(hx + H - R.pic[0], R.pic[0]); g.stroke(); }
        g.restore();
        g.fillStyle = '#FF6B6B'; g.fillRect(x0, R.pic[0], 2, H - R.pic[0]); g.fillRect(x0 + w - 2, R.pic[0], 2, H - R.pic[0]);
        if (isSel(k.id)) { g.strokeStyle = C.play; g.lineWidth = 2; g.strokeRect(x0 - 1, R.pic[0] - 1, w + 2, H - R.pic[0]); g.lineWidth = 1; }
        if (k.note && w > 60) this.label(g, k.note, x0 + 2, R.pic[1] - 4, 'rgba(120,30,30,.9)', x0 + w);
      }
      // in/out
      const io = VC.ui;
      if (io.inPt != null || io.outPt != null) {
        const a = io.inPt ?? io.outPt, b = io.outPt ?? io.inPt;
        const x0 = this.x(Math.min(a, b)), x1 = this.x(Math.max(a, b));
        g.fillStyle = 'rgba(76,141,255,.2)'; g.fillRect(x0, R.ruler[0], Math.max(2, x1 - x0), H);
        g.fillStyle = '#4C8DFF';
        if (io.inPt != null) g.fillRect(this.x(io.inPt) - 1, 0, 2, H);
        if (io.outPt != null) g.fillRect(this.x(io.outPt) - 1, 0, 2, H);
      }
      // chapters
      g.font = '10px "Segoe UI", system-ui, sans-serif';
      for (const h of M.project.chapters) {
        const c = M.clipById[h.clip]; if (!c) continue;
        const x = this.x(c.start + h.t);
        if (x < -150 || x > W) continue;
        const sel = isSel(h.id);
        const tw = Math.min(150, g.measureText(h.title || 'Chapter').width + 12);
        g.fillStyle = sel ? 'rgba(182,156,255,.4)' : 'rgba(182,156,255,.16)'; g.fillRect(x, R.chap[0] + 3, tw, 20);
        g.fillStyle = '#B69CFF'; g.fillRect(x, R.chap[0] + 3, 2, R.snd[1] - R.chap[0] - 3);
        g.fillStyle = C.chapT; g.save(); g.beginPath(); g.rect(x, R.chap[0], tw, 26); g.clip();
        g.fillText(h.title || 'Chapter', x + 6, R.chap[0] + 17); g.restore();
      }
      // clip joins
      g.fillStyle = 'rgba(255,255,255,.35)';
      for (const c of M.clipList) { const x = this.x(c.start); if (x > 0 && x < W) g.fillRect(x, R.pic[0], 1, H - R.pic[0]); }
    }

    label(g, text, x, y, bg, xmax) {
      g.font = '10px "Segoe UI", system-ui, sans-serif';
      const lx = Math.max(x, 2), w = Math.min(g.measureText(text).width + 10, Math.max(40, (xmax ?? 1e9) - lx + 120));
      g.fillStyle = bg; roundRect(g, lx, y - 10, w, 14, 3); g.fill();
      g.save(); g.beginPath(); g.rect(lx, y - 12, w, 16); g.clip();
      g.fillStyle = '#fff'; g.fillText(text, lx + 5, y + 1); g.restore();
    }

    // waveform of media `mid`; timeline time tt maps to media time (tt - tStart + mStart)
    drawWave(g, mid, tStart, mStart, a, b, color, alpha) {
      const w = VC.waves[mid];
      const mid_y = (R.snd[0] + R.snd[1]) / 2, half = (R.snd[1] - R.snd[0]) / 2 - 5;
      const x0 = Math.max(0, Math.floor(this.x(a))), x1 = Math.min(this.W, Math.ceil(this.x(b)));
      g.globalAlpha = alpha; g.fillStyle = color;
      if (!w) { g.fillRect(x0, mid_y - 1, x1 - x0, 2); g.globalAlpha = 1; return; }
      const rate = 50;
      for (let x = x0; x < x1; x++) {
        const ta = this.t(x) - tStart + mStart, tb = this.t(x + 1) - tStart + mStart;
        let i0 = Math.floor(ta * rate), i1 = Math.max(i0 + 1, Math.ceil(tb * rate));
        if (i1 <= 0 || i0 >= w.length) continue;
        i0 = Math.max(0, i0); i1 = Math.min(w.length, i1);
        let m = 0;
        const stride = Math.max(1, Math.floor((i1 - i0) / 64));
        for (let i = i0; i < i1; i += stride) if (w[i] > m) m = w[i];
        const h = Math.max(1, (m / 255) * half);
        g.fillRect(x, mid_y - h, 1, h * 2);
      }
      g.globalAlpha = 1;
    }

    // ---------- interaction ----------
    pos(e) { const r = this.c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

    hit(x, y) {
      const M = this.M, t = this.t(x);
      if (y >= R.pic[0]) {
        for (const k of M.project.cuts) {
          const c = M.clipById[k.clip]; if (!c) continue;
          const xa = this.x(c.start + k.s), xb = this.x(c.start + k.e);
          if (Math.abs(x - xa) <= EDGE && (xb - xa > EDGE * 2 || x < xa)) return { type: 'cut-edge', item: k, edge: 's', clip: c };
          if (Math.abs(x - xb) <= EDGE) return { type: 'cut-edge', item: k, edge: 'e', clip: c };
        }
        for (const k of M.project.cuts) {
          const c = M.clipById[k.clip]; if (!c) continue;
          const xa = this.x(c.start + k.s), xb = Math.max(xa + 3, this.x(c.start + k.e));
          if (x >= xa && x <= xb) return { type: 'cut', item: k };
        }
        for (const r of M.project.replacements) {
          const c = M.clipById[r.clip]; if (!c) continue;
          const xa = this.x(c.start + r.s), xb = Math.max(xa + 4, this.x(c.start + r.e));
          const [by, bh] = repBox();
          const inPic = r.kind !== 'sound' && y >= by - 2 && y <= by + bh + 2;
          const inSnd = r.kind !== 'picture' && y >= R.snd[0];
          if (x >= xa && x <= xb && (inPic || inSnd)) return { type: 'rep', item: r };
        }
        for (const s of M.project.suggestions) {
          const c = M.clipById[s.clip]; if (!c) continue;
          const xa = this.x(c.start + s.s), xb = Math.max(xa + 3, this.x(c.start + s.e));
          if (x >= xa && x <= xb) return { type: 'sugg', item: s };
        }
        if (y < R.pic[1]) {
          const c = M.clipList.find(c => t >= c.start && t < c.start + c.dur);
          if (c) return { type: 'clip', item: c };
        }
      } else if (y >= R.chap[0]) {
        for (const h of M.project.chapters) {
          const c = M.clipById[h.clip]; if (!c) continue;
          const xa = this.x(c.start + h.t);
          if (x >= xa - 3 && x <= xa + 120) return { type: 'chap', item: h };
        }
      }
      return { type: 'none' };
    }

    move(e) {
      const { x, y } = this.pos(e);
      const h = this.hit(x, y);
      this.c.style.cursor = h.type === 'cut-edge' ? 'ew-resize' : h.type === 'clip' ? 'grab' : 'default';
    }

    down(e) {
      if (e.button !== 0) return;
      const { x, y } = this.pos(e);
      const h = this.hit(x, y), app = VC.app, t = this.t(x);
      this.c.setPointerCapture(e.pointerId);
      const drag = (onMove, onUp) => {
        const mv = ev => onMove(this.pos(ev), ev);
        const up = ev => { this.c.removeEventListener('pointermove', mv); this.c.removeEventListener('pointerup', up); onUp && onUp(this.pos(ev), ev); };
        this.c.addEventListener('pointermove', mv); this.c.addEventListener('pointerup', up);
      };
      if (h.type === 'cut-edge') {
        app.snapshot();
        const k = h.item, c = h.clip;
        app.select('cut', k.id, false);
        drag(p => {
          const lt = this.t(p.x) - c.start;
          if (h.edge === 's') k.s = Math.max(0, Math.min(lt, k.e - 0.05));
          else k.e = Math.min(c.dur, Math.max(lt, k.s + 0.05));
          app.seek(c.start + k[h.edge], { keepPlaying: false });
          app.changed({ noUndo: true, light: true });
        }, () => { app.normalizeCuts(k.clip); app.changed({ noUndo: true }); });
        return;
      }
      if (h.type === 'cut') { app.select('cut', h.item.id); app.seek(t); return this.scrubFrom(drag); }
      if (h.type === 'rep') { app.select('rep', h.item.id); app.seek(t); return; }
      if (h.type === 'sugg') { app.select('sugg', h.item.id); app.seek(t); return this.scrubFrom(drag); }
      if (h.type === 'chap') { app.select('chap', h.item.id); const c = this.M.clipById[h.item.clip]; app.seek(c.start + h.item.t); return; }
      if (h.type === 'clip') {
        const c = h.item, x0 = x;
        let moved = false;
        drag(p => {
          if (!moved && Math.abs(p.x - x0) > 6) moved = true;
          if (moved) { this.dragClip = { id: c.clip.id, dx: p.x - x0 }; this.c.style.cursor = 'grabbing'; this.dirty = true; this.draw(); this.drawGhost(c, p.x - x0); }
          else app.seek(this.t(p.x));
        }, p => {
          this.dragClip = null;
          if (moved) app.dropClip(c.clip.id, c.start + c.dur / 2 + (p.x - x0) / this.pps);
          else this.dirty = true;
          this.draw();
        });
        app.seek(t);
        return;
      }
      app.select(null);
      app.seek(t);
      this.scrubFrom(drag);
    }
    scrubFrom(drag) { drag(p => VC.app.seek(this.t(p.x), true)); }
    drawGhost(c, dx) {
      const g = this.g;
      const x0 = this.x(c.start) + dx, w = c.dur * this.pps;
      g.globalAlpha = .7; g.fillStyle = c.color; roundRect(g, x0, R.pic[0] + 2, w, R.pic[1] - R.pic[0] - 4, 5); g.fill();
      g.strokeStyle = col().play; g.lineWidth = 2; g.stroke(); g.lineWidth = 1; g.globalAlpha = 1;
    }
    dbl(e) {
      const { x, y } = this.pos(e);
      const h = this.hit(x, y);
      if (h.type === 'cut') { const c = this.M.clipById[h.item.clip]; VC.app.seek(c.start + h.item.s); }
    }
    wheel(e) {
      if (e.ctrlKey) {
        e.preventDefault();
        const { x } = this.pos(e);
        this.setZoom(this.pps * (e.deltaY < 0 ? 1.25 : 0.8), this.t(x));
      } else if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        this.sc.scrollLeft += e.deltaY;
      }
    }
  }

  function roundRect(g, x, y, w, h, r) {
    g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h);
  }

  VC.Timeline = Timeline;
})();
