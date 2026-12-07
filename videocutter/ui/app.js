// Kaat-Jod app: model, screens, editing actions, inspector, dialogs, keyboard.
(() => {
  const $ = s => document.querySelector(s);
  const esc = VC.esc;
  const ui = VC.ui = { t: 0, sel: null, tab: 'cuts', inPt: null, outPt: null, skip: true, binSel: null,
    replace: null, previewRep: null, screen: null, quietJob: null, exportJob: null, savedAt: 0, multi: new Set() };
  VC.waves = {};
  const waveLoading = {};

  // ======================= model =======================
  const M = VC.M = {
    project: null, media: {}, path: null, info: {}, clipList: [], clipById: {}, total: 0,
    colorOf(mid) {
      const m = this.media[mid];
      if (!m || m.kind !== 'video') return VC.AUDIO_COLOR;
      const vids = Object.keys(this.project.media).filter(id => this.media[id] && this.media[id].kind === 'video');
      return VC.PALETTE[Math.max(0, vids.indexOf(mid)) % VC.PALETTE.length];
    },
    rebuild() {
      let t = 0;
      this.clipList = []; this.clipById = {};
      (this.project ? this.project.clips : []).forEach((clip, i) => {
        const m = this.media[clip.media];
        if (!m) return;
        const c = { clip, id: clip.id, media: clip.media, m, start: t, dur: m.duration || 0, idx: this.clipList.length, color: this.colorOf(clip.media) };
        this.clipList.push(c); this.clipById[c.id] = c;
        t += c.dur;
      });
      this.total = t;
    },
    locate(t) {
      const L = this.clipList;
      if (!L.length) return null;
      for (const c of L) if (t < c.start + c.dur) return { c, local: Math.max(0, t - c.start) };
      const c = L[L.length - 1];
      return { c, local: c.dur };
    },
    cutsOf(cid) { return this.project.cuts.filter(k => k.clip === cid).sort((a, b) => a.s - b.s); },
    cutAt(t) {
      const L = this.locate(t);
      if (!L) return null;
      const k = this.project.cuts.find(k => k.clip === L.c.id && L.local >= k.s && L.local < k.e);
      return k ? { cut: k, s: L.c.start + k.s, e: L.c.start + k.e } : null;
    },
    repsOf(cid) {
      const r = this.project.replacements.filter(r => r.clip === cid);
      if (ui.previewRep && ui.previewRep.clip === cid) r.push(ui.previewRep);
      return r;
    },
    segmentAt(t) {
      const L = this.locate(t);
      if (!L) return null;
      const c = L.c, x = L.local;
      const reps = this.repsOf(c.id);
      const cover = kinds => { for (let i = reps.length - 1; i >= 0; i--) { const r = reps[i];
        if (kinds.includes(r.kind) && r.s <= x && x < r.e && this.media[r.media]) return r; } return null; };
      let pic = cover(['picture', 'both']);
      if (pic && this.media[pic.media].kind !== 'video') pic = null;
      const snd = cover(['sound', 'both']);
      const marks = [c.dur];
      for (const r of reps) marks.push(r.s, r.e);
      for (const k of this.cutsOf(c.id)) marks.push(k.s, k.e);
      const next = Math.min(...marks.filter(m => m > x + 1e-4));
      return { c, local: x, end: c.start + (isFinite(next) ? next : c.dur),
        pic: { media: pic ? pic.media : c.media, time: pic ? pic.at + x - pic.s : x },
        snd: { media: snd ? snd.media : c.media, time: snd ? snd.at + x - snd.s : x }, picRep: pic, sndRep: snd };
    },
    removed(cid, upTo = Infinity) {
      return this.cutsOf(cid).reduce((a, k) => a + Math.max(0, Math.min(k.e, upTo) - k.s), 0);
    },
    finalAt(cid, local) {
      let f = 0;
      for (const c of this.clipList) {
        if (c.id === cid) {
          const k = this.project.cuts.find(k => k.clip === cid && local >= k.s && local < k.e);
          const at = k ? k.e : local;
          return f + at - this.removed(cid, at);
        }
        f += c.dur - this.removed(c.id);
      }
      return f;
    },
    finalTotal() { return this.clipList.reduce((a, c) => a + c.dur - this.removed(c.id), 0); },
    removedTotal() { return this.clipList.reduce((a, c) => a + this.removed(c.id), 0); },
    edits() {
      const pts = new Set();
      for (const c of this.clipList) {
        pts.add(c.start); pts.add(c.start + c.dur);
        for (const k of this.cutsOf(c.id)) { pts.add(c.start + k.s); pts.add(c.start + k.e); }
        for (const r of this.project.replacements.filter(r => r.clip === c.id)) { pts.add(c.start + r.s); pts.add(c.start + r.e); }
      }
      return [...pts].sort((a, b) => a - b);
    },
    usage(mid) {
      const idx = this.clipList.findIndex(c => c.media === mid);
      const reps = this.project.replacements.filter(r => r.media === mid).length;
      return { onTimeline: idx >= 0 ? idx + 1 : 0, reps };
    },
  };

  // ======================= undo + save =======================
  const undoStack = [], redoStack = [];
  const editable = () => JSON.stringify({ clips: M.project.clips, cuts: M.project.cuts, replacements: M.project.replacements,
    chapters: M.project.chapters, suggestions: M.project.suggestions });
  const restore = s => Object.assign(M.project, JSON.parse(s));

  // Save model: edits are copied to a recovery file a moment after each change (autosave), but the
  // project file itself only changes on Save (Ctrl+S) or Save as (Ctrl+Shift+S).
  const sig = p => p ? JSON.stringify([p.name, p.clips, p.cuts, p.replacements, p.chapters, p.suggestions,
    Object.keys(p.media || {}), p.export, p.previews]) : '';
  let savedSig = '';
  const isDirty = () => !!M.project && sig(M.project) !== savedSig;
  const fileName = () => (M.path || '').split(/[\\/]/).pop();
  function showSaveState() {
    const el = $('#save-state'), d = isDirty();
    el.classList.toggle('dirty', d);
    el.textContent = d ? '● Not saved' : M.path ? 'Saved · ' + fileName() : '';
    el.title = d ? 'Your edits are kept safe in a recovery copy. Press Save (Ctrl+S) to write them to the project file.' : (M.path || '');
  }
  const markSaved = () => { savedSig = sig(M.project); showSaveState(); };
  let recoveryPending = false; // a "bring back unsaved edits?" question is open: leave the recovery copy alone
  const autosave = async () => {
    if (!M.project || recoveryPending) return;
    showSaveState();
    try { await VC.api('/api/project/autosave', { project: M.project, clean: !isDirty() }); } catch (e) { /* server busy or closing */ }
  };
  const scheduleSave = VC.debounce(autosave, 700);
  const saveNow = async (as = false) => {
    if (!M.project) return false;
    $('#save-state').textContent = 'Saving…';
    try {
      const r = await VC.api('/api/project/save', { project: M.project, remember: true, length: M.finalTotal(), save_as: !!as });
      if (r.cancelled) { showSaveState(); return false; }
      M.path = r.path;
      if (r.name) { M.project.name = r.name; $('#proj-name').value = r.name; }
      markSaved();
      VC.toast(as ? 'Saved as a new project: ' + fileName() : 'Saved', as ? 3000 : 1000);
      return true;
    } catch (e) { $('#save-state').textContent = 'Not saved: ' + e.message; return false; }
  };
  // Leaving the project (Projects button): ask first if there are unsaved edits.
  function confirmLeave() {
    if (!isDirty()) return Promise.resolve(true);
    return new Promise(res => {
      $('#modal').innerHTML = `<div class="dialog" style="max-width:480px"><div class="dlg-head"><h2>Save your edits?</h2></div>
        <div class="dlg-body"><span>“${esc(M.project.name)}” has edits that aren't saved to the project file yet.</span>
        <div class="row gap" style="justify-content:flex-end"><button data-leave="cancel">Cancel</button><button data-leave="discard">Don't save</button><button class="primary" data-leave="save">${VC.ic('save')}Save</button></div></div></div>`;
      $('#modal').hidden = false;
      $('#modal').onclick = async e => {
        const b = e.target.closest('[data-leave]'); if (!b) return;
        $('#modal').onclick = null; $('#modal').hidden = true;
        const how = b.dataset.leave;
        if (how === 'save') return res(await saveNow());
        if (how === 'discard') { try { await VC.api('/api/project/discard', {}); } catch (er) { /* ignore */ } M.project = null; return res(true); }
        res(false);
      };
    });
  }
  // A project opened with a newer recovery copy (edits that were never saved): offer to bring them back.
  function offerRecovery(st) {
    const r = st.recovery;
    if (!r || !r.project || sig(r.project) === sig(M.project)) { if (r) VC.api('/api/project/recovery', { use: false }); return; }
    recoveryPending = true;
    $('#modal').innerHTML = `<div class="dialog" style="max-width:500px"><div class="dlg-head"><h2>Bring back unsaved edits?</h2></div>
      <div class="dlg-body"><span>This project has edits from ${esc(new Date(r.saved * 1000).toLocaleString())} that were never saved, maybe because the window was closed.</span>
      <div class="row gap" style="justify-content:flex-end"><button data-rec="no">Throw them away</button><button class="primary" data-rec="yes">Bring them back</button></div></div></div>`;
    $('#modal').hidden = false;
    $('#modal').onclick = async e => {
      const b = e.target.closest('[data-rec]'); if (!b) return;
      $('#modal').onclick = null; $('#modal').hidden = true; recoveryPending = false;
      try {
        const res = await VC.api('/api/project/recovery', { use: b.dataset.rec === 'yes' });
        if (b.dataset.rec === 'yes') { adopt(res); savedSig = '?'; show('editor'); VC.toast('Edits brought back. Save to keep them.', 3500); }
      } catch (er) { VC.toast(er.message, 5000); }
    };
  }

  // ======================= app actions =======================
  let tl, player;
  const app = VC.app = {
    snapshot() { undoStack.push(editable()); if (undoStack.length > 300) undoStack.shift(); redoStack.length = 0; },
    undo() { if (!undoStack.length) return VC.toast('Nothing to undo'); redoStack.push(editable()); restore(undoStack.pop()); ui.sel = null; app.changed({ noUndo: true }); VC.toast('Undone', 900); },
    redo() { if (!redoStack.length) return VC.toast('Nothing to redo'); undoStack.push(editable()); restore(redoStack.pop()); ui.sel = null; app.changed({ noUndo: true }); VC.toast('Redone', 900); },
    changed(opts = {}) {
      M.rebuild();
      if (tl) { tl.fitLimits(); tl.layout(); }
      if (!opts.light) { renderInspector(); renderBin(); renderTabs(); }
      renderStatus(); updateClock(); showSaveState();
      if (player && !player.playing) player.show(ui.t);
      scheduleSave();
    },
    seek(t, noFollow) {
      t = Math.max(0, Math.min(M.total, t));
      if (tl && !noFollow) tl.ensureVisible(t); // any jump keeps the playhead on screen
      app.setTime(t);
      if (player.playing) player.apply(t, true); else player.show(t);
    },
    setTime(t, fromPlayer) {
      ui.t = Math.max(0, Math.min(M.total, t));
      updateClock();
      if (tl) { if (fromPlayer) tl.ensureVisible(ui.t); tl.draw(); }
    },
    select(type, id, render = true, add = false) {
      // Ctrl+click adds to the selection (cuts only); a cut that crosses clips is picked as one.
      if (add && type === 'cut' && ui.sel && ui.sel.type === 'cut') {
        const g = groupOf(id), on = g.some(x => ui.multi.has(x));
        g.forEach(x => on ? ui.multi.delete(x) : ui.multi.add(x));
        if (!ui.multi.size) ui.sel = null; else if (on && g.includes(ui.sel.id)) ui.sel = { type, id: [...ui.multi][0] };
      } else {
        ui.sel = type ? { type, id } : null;
        ui.multi = new Set(type === 'cut' ? groupOf(id) : []);
      }
      if (type) ui.tab = { cut: 'cuts', sugg: 'suggestions', rep: 'replaced', chap: 'chapters' }[type] || ui.tab;
      if (type) ui.replace = null;
      if (tl) { tl.dirty = true; tl.draw(); }
      if (render) { renderTabs(); renderInspector(); }
      const el = id && document.querySelector(`[data-card="${id}"]`);
      if (el) el.scrollIntoView({ block: 'nearest' });
    },
    playState(on) { $('#play-ic').innerHTML = VC.ic(on ? 'pause' : 'play', 22); $('#btn-play').setAttribute('aria-label', on ? 'Pause (Space)' : 'Play (Space)'); },
    syncZoom() {
      const z = $('#zoom');
      const lo = Math.log(tl.minPps), hi = Math.log(tl.maxPps);
      z.value = Math.round((Math.log(tl.pps) - lo) / (hi - lo || 1) * 1000);
    },
    normalizeCuts(cid) {
      const ks = M.cutsOf(cid);
      const out = [];
      for (const k of ks) {
        const last = out[out.length - 1];
        if (last && k.s <= last.e + 1e-6) { last.e = Math.max(last.e, k.e); if (!last.note) last.note = k.note; }
        else out.push(k);
      }
      M.project.cuts = M.project.cuts.filter(k => k.clip !== cid || out.includes(k)).filter(k => k.e - k.s > 0.01);
    },
    addCut(cid, s, e, note) {
      const c = M.clipById[cid];
      s = Math.max(0, s); e = Math.min(c.dur, e);
      if (e - s < 0.05) return null;
      const k = { id: VC.uid('k'), clip: cid, s, e, note: note || '' };
      M.project.cuts.push(k);
      app.normalizeCuts(cid);
      return M.project.cuts.find(x => x.clip === cid && x.s <= s + 1e-6 && x.e >= e - 1e-6) || k;
    },
    cutRange(a, b, note) {
      let last = null;
      for (const c of M.clipList) {
        const s = Math.max(a, c.start), e = Math.min(b, c.start + c.dur);
        if (e - s > 0.05) last = app.addCut(c.id, s - c.start, e - c.start, note) || last;
      }
      return last;
    },
    dropClip(id, centerT) {
      const others = M.clipList.filter(c => c.id !== id);
      const idx = others.filter(c => c.start + c.dur / 2 < centerT).length;
      const order = others.map(c => c.clip);
      order.splice(idx, 0, M.project.clips.find(c => c.id === id));
      if (order.map(c => c.id).join() !== M.project.clips.map(c => c.id).join()) {
        app.snapshot(); M.project.clips = order; app.changed({ noUndo: true }); VC.toast('Clip order changed');
      }
    },
  };

  // ======================= editing commands =======================
  const cmd = {
    // Either end can be marked first; the cut always runs from the earlier mark to the later one.
    markIn() { ui.inPt = ui.t; tl.dirty = true; tl.draw(); },
    markOut() { ui.outPt = ui.t; tl.dirty = true; tl.draw(); },
    clearMarks() { ui.inPt = ui.outPt = null; tl.dirty = true; tl.draw(); },
    cut() {
      if (ui.inPt != null && ui.outPt != null) {
        app.snapshot();
        const k = app.cutRange(Math.min(ui.inPt, ui.outPt), Math.max(ui.inPt, ui.outPt), '');
        ui.inPt = ui.outPt = null;
        if (k) { app.select('cut', k.id, false); ui.tab = 'cuts'; }
        app.changed({ noUndo: true });
        return;
      }
      if (ui.sel && ui.sel.type === 'sugg') return cmd.accept(ui.sel.id);
      VC.toast('Mark both ends first (I and O, in any order), then press X');
    },
    accept(id) {
      const s = M.project.suggestions.find(x => x.id === id);
      if (!s || s.kind === 'scene') return;
      app.snapshot();
      const k = app.addCut(s.clip, s.s, s.e, 'Quiet part');
      M.project.suggestions = M.project.suggestions.filter(x => x.id !== id);
      const next = M.project.suggestions.find(x => x.kind !== 'scene');
      ui.sel = next ? { type: 'sugg', id: next.id } : (k ? { type: 'cut', id: k.id } : null);
      app.changed({ noUndo: true });
    },
    acceptAll() {
      const q = M.project.suggestions.filter(s => s.kind !== 'scene');
      if (!q.length) return;
      app.snapshot();
      for (const s of q) app.addCut(s.clip, s.s, s.e, 'Quiet part');
      const n = q.length;
      M.project.suggestions = M.project.suggestions.filter(s => s.kind === 'scene');
      ui.sel = null; app.changed({ noUndo: true }); VC.toast(`${n} quiet parts cut`);
    },
    dismiss(id) {
      app.snapshot();
      M.project.suggestions = M.project.suggestions.filter(x => x.id !== id);
      ui.sel = null; app.changed({ noUndo: true });
    },
    chapter() {
      const L = M.locate(ui.t);
      if (!L) return;
      app.snapshot();
      const n = M.project.chapters.length + 1;
      const h = { id: VC.uid('h'), clip: L.c.id, t: L.local, title: n === 1 ? 'Introduction' : `Chapter ${n}` };
      M.project.chapters.push(h);
      app.select('chap', h.id, false);
      app.changed({ noUndo: true });
      const i = document.querySelector(`[data-card="${h.id}"] input`); // rendered synchronously by changed()
      if (i) { i.focus(); i.select(); }
    },
    deleteSel() {
      const s = ui.sel;
      if (!s) return;
      app.snapshot();
      const P = M.project;
      if (s.type === 'cut') {
        const gone = new Set([s.id, ...ui.multi]);
        P.cuts = P.cuts.filter(x => !gone.has(x.id));
        if (gone.size > 1) VC.toast('Those parts are back in the video (Ctrl+Z to undo)', 1800);
        ui.multi = new Set();
      }
      if (s.type === 'rep') P.replacements = P.replacements.filter(x => x.id !== s.id);
      if (s.type === 'chap') P.chapters = P.chapters.filter(x => x.id !== s.id);
      if (s.type === 'sugg') P.suggestions = P.suggestions.filter(x => x.id !== s.id);
      ui.sel = null; app.changed({ noUndo: true });
    },
    // Seconds jumps keep playing if playing; frame steps pause (you want to look at one frame).
    step(dt) { app.seek(ui.t + dt); },
    frame(dir) {
      player.pause();
      const L = M.locate(ui.t), fps = (L && L.c.m.video && L.c.m.video.fps) || 30;
      app.seek(ui.t + dir / fps);
    },
    edit(dir) {
      const pts = M.edits();
      const t = dir > 0 ? pts.find(p => p > ui.t + 0.02) : [...pts].reverse().find(p => p < ui.t - 0.02);
      if (t != null) { player.pause(); app.seek(t); }
    },
    replace(rep) {
      player.pause();
      if (rep) { ui.replace = { ...rep, editing: rep.id }; return openReplace(); }
      if (ui.inPt == null || ui.outPt == null) return VC.toast('Mark both ends first (I and O, in any order), then press R');
      const a = Math.min(ui.inPt, ui.outPt), b = Math.max(ui.inPt, ui.outPt);
      const La = M.locate(a), Lb = M.locate(b - 0.001);
      if (!La || La.c.id !== Lb.c.id) return VC.toast('A replaced part has to stay inside one clip. Mark In and Out within the same clip.');
      const c = La.c;
      const firstOther = Object.values(M.media).find(m => m.id !== c.media && !m.error && m.has_audio);
      ui.replace = { clip: c.id, s: a - c.start, e: b - c.start, kind: 'sound', media: firstOther ? firstOther.id : null, at: 0, how: 'manual' };
      openReplace();
    },
    findQuiet() { openQuietScan(); },
    findScenes() { openSceneScan(); },
  };
  VC.cmd = cmd;

  // ======================= clock / overlays =======================
  function updateClock() {
    const tin = $('#tc-in');
    if (document.activeElement !== tin) { tin.value = VC.fmtPrecise(ui.t); $('#tc-sub').textContent = 'of ' + VC.fmtHMS(M.total); }
    const L = M.locate(ui.t);
    updateClipBar(L);
    $('#tc-out').textContent = L ? VC.fmtHMS(M.finalAt(L.c.id, L.local)) : '0:00';
    const cut = M.cutAt(ui.t);
    $('#ov-cut').hidden = !cut;
    if (cut) $('#ov-cut-note').textContent = cut.cut.note || '';
    if (L) {
      $('#ov-clip').textContent = `Clip ${L.c.idx + 1} · ${L.c.m.name}`;
      $('#ov-local').textContent = 'in clip ' + VC.fmtLocal(L.local);
      const s = M.segmentAt(ui.t);
      const nm = id => (M.media[id] ? (M.clipList.find(c => c.media === id) ? 'Clip ' + (M.clipList.find(c => c.media === id).idx + 1) : M.media[id].name) : '?');
      $('#chip-src').textContent = s ? `Picture: ${nm(s.pic.media)} · Sound: ${nm(s.snd.media)}` : '';
      const orig = s && player && player.usingOriginal(s.pic.media);
      $('#chip-preview').textContent = orig ? 'ORIGINAL FILE' : 'PREVIEW COPY';
      $('#chip-preview').title = orig ? 'Playing your original 4K file until its preview copy is ready. Jumping around is a little slower.' : 'Playing the small preview copy. Export uses your original files.';
    } else { $('#ov-clip').textContent = ''; $('#ov-local').textContent = ''; $('#chip-src').textContent = ''; }
    $('#chip-skip').hidden = !ui.skip;
  }

  // Bar under the video: where you are inside the clip that's showing. Click or drag to move.
  let cbKey = '';
  function updateClipBar(L) {
    const bar = $('#clipbar');
    bar.style.visibility = L ? '' : 'hidden';
    if (!L) return;
    const c = L.c, f = c.dur ? Math.min(1, L.local / c.dur) * 100 : 0;
    $('#cb-now').textContent = VC.fmtHMS(L.local);
    $('#cb-len').textContent = VC.fmtHMS(c.dur);
    $('#cb-fill').style.width = f + '%';
    $('#cb-knob').style.left = f + '%';
    const cuts = M.cutsOf(c.id), key = c.id + ':' + c.dur + ':' + cuts.map(k => k.s + '-' + k.e).join(',');
    if (key !== cbKey) {
      cbKey = key;
      $('#cb-cuts').innerHTML = cuts.map(k => `<div class="cut" style="left:${k.s / c.dur * 100}%;width:${(k.e - k.s) / c.dur * 100}%"></div>`).join('');
    }
  }
  function setSkip(on) {
    ui.skip = on;
    const b = $('#btn-skip');
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
    updateClock();
  }
  function setTheme(th) {
    document.documentElement.dataset.theme = th;
    try { localStorage.setItem('vc-theme', th); } catch (e) { /* private window */ }
    if (tl) tl.themeChanged();
    drawStrip();
  }
  // Screen size: narrow (4:3, small laptops) moves the media list into a tab; short gets smaller controls.
  function layoutMode() {
    const b = document.body, narrow = innerWidth < 1280, short = innerHeight < 900;
    const was = [b.classList.contains('narrow'), b.classList.contains('short')];
    b.classList.toggle('narrow', narrow); b.classList.toggle('short', short);
    const bin = $('#bin'), insp = $('.insp');
    if (narrow && bin.parentElement !== insp) { insp.appendChild(bin); bin.classList.remove('standalone'); }
    if (!narrow && bin.parentElement === insp) { $('.workspace').insertBefore(bin, $('.center')); bin.classList.add('standalone'); if (ui.tab === 'media') ui.tab = 'cuts'; }
    if (was[0] !== narrow || was[1] !== short) {
      if (M.project && ui.screen === 'editor') { renderTabs(); renderInspector(); }
      if (tl) requestAnimationFrame(() => { fitFrame(); tl.resize(); });
    }
  }

  function fitFrame() {
    const st = $('#stage'), fr = $('#frame');
    const w = st.clientWidth - 24, h = st.clientHeight - 24;
    const fw = Math.min(w, h * 16 / 9);
    fr.style.width = fw + 'px'; fr.style.height = fw * 9 / 16 + 'px';
  }

  // ======================= rendering: tabs + inspector =======================
  function renderTabs() {
    const P = M.project;
    const narrow = document.body.classList.contains('narrow');
    const tabs = [...(narrow ? [['media', 'Media', Object.keys(P.media).length]] : []), ['cuts', 'Cuts', cutGroups().length], ['suggestions', 'Suggested', P.suggestions.length],
      ['replaced', 'Replaced', P.replacements.length], ['chapters', 'Chapters', P.chapters.length]];
    $('#tabs').innerHTML = tabs.map(([k, l, n]) =>
      `<button data-tab="${k}" class="${ui.tab === k && !ui.replace ? 'on' : ''}">${l} <span class="cnt">${n}</span></button>`).join('');
  }

  const clipName = cid => { const c = M.clipById[cid]; return c ? `Clip ${c.idx + 1}` : '?'; };
  const clipColor = cid => { const c = M.clipById[cid]; return c ? c.color : '#555'; };
  // A cut that runs over the end of one clip into the next is stored as one cut per clip;
  // the list shows it as one entry and picks or removes the pieces together.
  function cutGroups() {
    const out = []; let prev = null;
    for (const c of M.clipList) for (const k of M.cutsOf(c.id)) {
      const pc = prev && M.clipById[prev.clip];
      if (pc && pc.idx === c.idx - 1 && prev.e >= pc.dur - 0.02 && k.s <= 0.02) out[out.length - 1].push(k);
      else out.push([k]);
      prev = k;
    }
    return out;
  }
  const groupOf = id => (cutGroups().find(g => g.some(k => k.id === id)) || [{ id }]).map(k => k.id);

  function renderInspector() {
    if (!M.project) return;
    const box = $('#insp');
    const narrow = document.body.classList.contains('narrow'), media = narrow && ui.tab === 'media' && !ui.replace;
    box.hidden = media; $('#bin').hidden = narrow && !media;
    if (media) return;
    if (ui.replace) return renderReplace();
    const P = M.project, sel = ui.sel ? ui.sel.id : null;
    let h = '';
    if (ui.tab === 'cuts') {
      const list = cutGroups();
      h += `<div class="row" style="justify-content:space-between"><strong>${list.length} cut${list.length === 1 ? '' : 's'} remove ${VC.fmtHMS(M.removedTotal())}</strong><span class="muted small">Final ${VC.fmtHMS(M.finalTotal())}</span></div>
        <div class="hint">Mark both ends with <b>I</b> and <b>O</b> (any order), then <b>X</b> to cut. Drag a red edge on the timeline to adjust. Ctrl+click to pick several, <b>Delete</b> puts them back.</div>`;
      list.forEach((g, i) => {
        const a = g[0], z = g[g.length - 1], ids = g.map(k => k.id).join(','), len = g.reduce((t, k) => t + k.e - k.s, 0);
        const on = g.some(k => k.id === sel || ui.multi.has(k.id));
        const where = g.length > 1 ? `${clipName(a.clip)} → ${clipName(z.clip)}` : clipName(a.clip);
        h += `<div class="card ${on ? 'sel' : ''}" data-card="${a.id}" data-pick="cut">
          <div class="top"><span class="muted">#${i + 1}</span><span class="dot" style="background:${clipColor(a.clip)}"></span><span>${where}</span>
          <span class="rng">${VC.fmtLocal(a.s)} → ${VC.fmtLocal(z.e)}</span><span class="len">−${VC.fmtLocal(len)}</span></div>
          <div class="row gap"><input class="note" data-note="${ids}" value="${esc(a.note)}" placeholder="Reason (optional)" aria-label="Reason for cut ${i + 1}" style="flex:1;min-width:0">
          <span class="acts"><button class="ib" data-act="play-edges" data-id="${a.id}" aria-label="Play edges" data-tip="Play edges|Plays from 3 s before the cut to 3 s after it, skipping the cut, so you can hear how it joins.">${VC.ic('play')}</button>
          <button class="ib del" data-act="restore" data-id="${ids}" aria-label="Remove this cut" data-tip="Remove this cut|Puts this part back in the video (Delete).">${VC.ic('trash')}</button></span></div></div>`;
      });
      if (!list.length) h += '<div class="hint">No cuts yet.</div>';
    } else if (ui.tab === 'suggestions') {
      const running = ui.quietJob && ['queued', 'running'].includes(ui.quietJob.state);
      h += `<div class="hint">These parts look like dead time: the sound stays quiet for a long stretch. Nothing is cut until you accept.</div>
        <div class="row gap wrap small"><label for="q-db" class="muted">Quieter than</label><input id="q-db" class="field" style="width:70px;height:28px" value="${ui.qdb ?? -45}"><span class="muted">dB for at least</span>
        <input id="q-min" class="field" style="width:56px;height:28px" value="${ui.qmin ?? 20}" aria-label="Minimum seconds"><span class="muted">s</span>
        <button class="sm" data-act="scan" ${running ? 'disabled' : ''}>${P.suggestions.length || ui.scanned ? 'Scan again' : 'Find quiet parts'}</button></div>`;
      if (running) h += `<div class="small">${esc(ui.quietJob.message || 'Listening…')}</div><div class="progress"><i style="width:${Math.round(ui.quietJob.pct * 100)}%"></i></div>`;
      const sj = ui.sceneJob, sRun = sj && ['queued', 'running'].includes(sj.state);
      if (sRun) h += `<div class="small">${esc(sj.message || 'Looking at the picture…')}</div><div class="progress"><i style="width:${Math.round(sj.pct * 100)}%"></i></div>`;
      const nq = P.suggestions.filter(s => s.kind !== 'scene').length;
      if (nq) h += `<button class="amber" data-act="accept-all" style="justify-content:center">Accept all ${nq} quiet parts as cuts</button>`;
      else if (ui.scanned && !running) h += '<div class="hint">No long quiet parts found with these settings.</div>';
      const list = [...P.suggestions].sort((a, b) => (M.clipById[a.clip]?.start ?? 0) + a.s - (M.clipById[b.clip]?.start ?? 0) - b.s);
      for (const s of list) {
        if (s.kind === 'scene') {
          h += `<div class="card sug ${sel === s.id ? 'sel' : ''}" data-card="${s.id}" data-pick="sugg">
          <div class="top"><span class="dot" style="background:${clipColor(s.clip)}"></span><span>${clipName(s.clip)}</span><span class="rng">${VC.fmtLocal(s.s)}</span>
          <span style="margin-left:auto;color:var(--sug-t)">scene change</span></div>
          <div class="small muted">The picture jumps here. Look before and after: if a dead part sits around it, mark it with I and O and cut.</div>
          <div class="row gap"><button class="xs" data-act="preview-sugg" data-id="${s.id}">Look</button><button class="xs" data-act="dismiss" data-id="${s.id}">Dismiss</button></div></div>`;
          continue;
        }
        h += `<div class="card sug ${sel === s.id ? 'sel' : ''}" data-card="${s.id}" data-pick="sugg">
          <div class="top"><span class="dot" style="background:${clipColor(s.clip)}"></span><span>${clipName(s.clip)}</span><span class="rng">${VC.fmtLocal(s.s)} → ${VC.fmtLocal(s.e)}</span>
          <span style="margin-left:auto;color:var(--sug-t)">${VC.fmtLocal(s.e - s.s)}</span></div>
          <div class="small muted">${s.kind === 'scene' ? 'Sudden change in the picture' : `Quieter than ${s.db} dB the whole time`}</div>
          <div class="row gap"><button class="xs" data-act="preview-sugg" data-id="${s.id}">Preview</button><button class="xs amber" data-act="accept" data-id="${s.id}">${s.kind === 'scene' ? 'Cut here ⏎' : 'Accept ⏎'}</button><button class="xs" data-act="dismiss" data-id="${s.id}">Dismiss</button></div></div>`;
      }
    } else if (ui.tab === 'replaced') {
      h += `<div class="hint">Each moment plays picture from one file and sound from one file. Mark a part with <b>I</b> and <b>O</b>, then press <b>R</b> to take its picture or sound from another file. Nothing is mixed.</div>`;
      for (const r of P.replacements) {
        const src = M.media[r.media];
        h += `<div class="card ${sel === r.id ? 'sel' : ''}" data-card="${r.id}" data-pick="rep">
          <div class="top"><span class="tag" style="background:${r.kind === 'sound' ? '#2D6B60' : '#C0446E'}">${r.kind === 'sound' ? 'Sound' : r.kind === 'picture' ? 'Picture' : 'Picture + sound'}</span>
          <span>${clipName(r.clip)}</span><span class="rng">${VC.fmtLocal(r.s)} → ${VC.fmtLocal(r.e)}</span></div>
          <div class="small" style="color:var(--soft)">From <b>${esc(src ? src.name : 'missing file')}</b> starting at <span class="mono">${VC.fmtPrecise(r.at)}</span></div>
          <div class="row gap"><span class="small" style="flex:1;color:${r.how === 'matched' ? 'var(--ok)' : '#FFD08A'}">${r.how === 'matched' ? 'Lined up by sound' : 'Placed by hand'}</span>
          <button class="xs" data-act="edit-rep" data-id="${r.id}">Edit</button><button class="xs" data-act="del-rep" data-id="${r.id}">Use original</button></div></div>`;
      }
      if (!P.replacements.length) h += '<div class="hint">Nothing replaced yet.</div>';
    } else if (ui.tab === 'chapters') {
      const list = P.chapters.map(c => ({ c, out: M.clipById[c.clip] ? M.finalAt(c.clip, c.t) : null })).filter(x => x.out != null).sort((a, b) => a.out - b.out);
      h += `<div class="hint">Press <b>M</b> at the start of each program. Times below are in the final video, after cuts.</div>`;
      for (const { c, out } of list) {
        h += `<div class="row gap ${sel === c.id ? 'sel' : ''}" data-card="${c.id}"><button class="xs mono" data-act="goto-chap" data-id="${c.id}" style="width:70px;color:#D5C8FF">${VC.fmtHMS(out)}</button>
          <input class="field" style="flex:1;min-width:0;height:30px;font-size:12px" data-title="${c.id}" value="${esc(c.title)}" aria-label="Chapter title">
          <button class="xs" data-act="del-chap" data-id="${c.id}" aria-label="Remove chapter">${VC.icon.x}</button></div>`;
      }
      const checks = [];
      if (list.length) {
        checks.push([list[0].out < 0.5, 'First chapter starts at 0:00', 'First chapter must start at 0:00 (put one at the very start)']);
        checks.push([list.length >= 3, `${list.length} chapters (at least 3 needed)`, `Only ${list.length} chapter${list.length === 1 ? '' : 's'}: YouTube needs at least 3`]);
        const ends = list.map((x, i) => (i + 1 < list.length ? list[i + 1].out : M.finalTotal()) - x.out);
        checks.push([ends.every(d => d >= 10), 'Every chapter is 10 seconds or longer', 'Some chapters are shorter than 10 seconds']);
        h += `<div class="card" style="cursor:default"><strong class="small">YouTube chapter rules</strong>${checks.map(([ok, a, b]) => `<span class="${ok ? 'okline' : 'warnline'}">${ok ? '✓ ' + a : '⚠ ' + b}</span>`).join('')}</div>`;
        const text = list.map(x => `${VC.fmtHMS(x.out)} ${x.c.title}`).join('\n');
        h += `<div class="eyebrow">For the video description</div><div class="descbox" id="desc">${esc(text)}</div>
          <button class="sm" data-act="copy-desc" style="justify-content:center;border-color:#B69CFF;color:#E2D8FF">Copy chapter list</button>`;
      } else h += '<div class="hint">No chapters yet.</div>';
    }
    box.innerHTML = h;
  }

  // ======================= replace panel =======================
  function openReplace() { ui.tab = 'replaced'; renderTabs(); renderReplace(); }
  function closeReplace() { ui.replace = null; ui.previewRep = null; player.pause(); renderTabs(); renderInspector(); tl.dirty = true; tl.draw(); }

  function renderReplace() {
    const r = ui.replace, c = M.clipById[r.clip];
    if (!c) { ui.replace = null; return renderInspector(); }
    const len = r.e - r.s;
    const files = Object.values(M.media).filter(m => !m.error && (r.kind === 'sound' ? m.has_audio : m.kind === 'video') && m.id !== (r.kind === 'sound' ? null : c.media));
    if (!files.find(f => f.id === r.media)) r.media = files[0] ? files[0].id : null;
    const src = M.media[r.media];
    const short = src && r.at + len > src.duration + 0.05;
    $('#insp').innerHTML = `
      <div class="row gap"><strong style="font-size:15px">${r.editing ? 'Edit replaced part' : 'Replace part with another file'}</strong></div>
      <div class="small muted">${clipName(r.clip)} · <span class="mono">${VC.fmtLocal(r.s)} → ${VC.fmtLocal(r.e)}</span> · ${VC.fmtLocal(len)} long</div>
      <div class="eyebrow">What to replace</div>
      <div class="stack">${[['sound', 'Sound only', 'Picture stays as it is'], ['picture', 'Picture only', 'Sound stays as it is'], ['both', 'Picture and sound', 'Both from the other file']]
        .map(([k, a, b]) => `<button class="radio ${r.kind === k ? 'on' : ''}" data-rk="${k}"><span class="o"></span><span><b>${a}</b> <span class="muted small">· ${b}</span></span></button>`).join('')}</div>
      <div class="eyebrow">Take it from</div>
      <div class="stack">${files.map(f => `<button class="radio ${f.id === r.media ? 'on' : ''}" data-rm="${f.id}"><span class="o"></span><span style="flex:1;overflow:hidden;text-overflow:ellipsis">${esc(f.name)}</span><span class="muted small">${f.kind} · ${VC.fmtHMS(f.duration)}</span></button>`).join('') || '<div class="hint">Import another video or audio file first.</div>'}</div>
      <div class="eyebrow">Start from this point in that file</div>
      <div class="row gap wrap"><input id="rep-at" class="field mono" style="width:120px" value="${VC.fmtPrecise(r.at)}" aria-label="Start point in the other file">
        <button class="xs" data-nudge="-1">−1 s</button><button class="xs" data-nudge="-0.0333">−1 frame</button><button class="xs" data-nudge="0.0333">+1 frame</button><button class="xs" data-nudge="1">+1 s</button></div>
      <div class="strip" id="rep-strip" title="Click or drag to choose where to start"><canvas id="rep-canvas"></canvas></div>
      <div class="small muted">The green box is the ${VC.fmtLocal(len)} that will be used.</div>
      ${short ? '<div class="warnline">This file ends before the part does. The rest of the part will have no sound/picture from it.</div>' : ''}
      <div class="card" style="cursor:default;background:#13161C"><strong class="small">Line it up by sound?</strong>
        <span class="small muted">Only runs when you click. Skip it if the new sound is a different recording, like replacing flagged music.</span>
        <div id="sync-area" class="row gap wrap">${ui.syncResult ? syncResultHtml() : `<button class="sm" data-act="sync" ${src ? '' : 'disabled'}>Find matching point</button>`}</div></div>
      <div class="row gap wrap"><button data-act="rep-listen" ${src ? '' : 'disabled'}>Listen to the switch</button><div style="flex:1"></div>
        <button data-act="rep-cancel">Cancel</button><button class="primary" data-act="rep-ok" ${src ? '' : 'disabled'}>${r.editing ? 'Save' : 'Replace ' + (r.kind === 'both' ? 'picture and sound' : r.kind)}</button></div>`;
    drawStrip();
  }
  function syncResultHtml() {
    const s = ui.syncResult;
    if (s.busy) return '<span class="small muted">Listening to both files…</span>';
    if (s.error) return `<span class="warnline">${esc(s.error)}</span><button class="sm" data-act="sync">Try again</button>`;
    const strong = s.score >= 0.5;
    return `<span class="small" style="color:${strong ? 'var(--ok)' : '#FFD08A'}">Best match at <span class="mono">${VC.fmtPrecise(s.at)}</span> · ${strong ? 'a strong match' : 'a weak match, check by listening'}</span>
      <button class="sm" data-act="sync-use" style="background:var(--ok);color:#06210F;border:none;font-weight:600">Use it</button><button class="sm" data-act="sync-keep">Keep my time</button>`;
  }
  function drawStrip() {
    const r = ui.replace, cv = $('#rep-canvas');
    if (!cv) return;
    const src = M.media[r.media];
    const w = cv.clientWidth, h = cv.clientHeight, dpr = window.devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = h * dpr;
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    if (!src) return;
    const D = Math.max(1, src.duration), wave = VC.waves[src.id];
    if (!wave) loadWave(src.id).then(() => drawStrip());
    g.fillStyle = '#5C6B80';
    for (let x = 0; x < w; x++) {
      let m = 0;
      if (wave) { const i0 = Math.floor(x / w * D * 50), i1 = Math.max(i0 + 1, Math.floor((x + 1) / w * D * 50)); for (let i = i0; i < i1 && i < wave.length; i += Math.max(1, Math.floor((i1 - i0) / 50))) m = Math.max(m, wave[i]); }
      const hh = wave ? Math.max(1, m / 255 * (h / 2 - 4)) : 1;
      g.fillRect(x, h / 2 - hh, 1, hh * 2);
    }
    const len = r.e - r.s, x0 = r.at / D * w, x1 = (r.at + len) / D * w;
    g.fillStyle = 'rgba(79,163,148,.25)'; g.fillRect(x0, 2, Math.max(3, x1 - x0), h - 4);
    g.strokeStyle = '#4FA394'; g.lineWidth = 2; g.strokeRect(x0, 2, Math.max(3, x1 - x0), h - 4);
  }
  function setRepAt(at, how) {
    const r = ui.replace, src = M.media[r.media];
    r.at = Math.max(0, Math.min(at, src ? Math.max(0, src.duration - 0.05) : at));
    if (how) r.how = how;
    const inp = $('#rep-at'); if (inp) inp.value = VC.fmtPrecise(r.at);
    drawStrip();
    if (ui.previewRep) ui.previewRep = { ...r, id: '__preview' };
  }
  async function runSync() {
    const r = ui.replace;
    ui.syncResult = { busy: true }; renderReplace();
    try {
      const res = await VC.api('/api/sync', { clip: r.clip, s: r.s, e: r.e, media: r.media });
      ui.syncResult = res;
    } catch (e) { ui.syncResult = { error: e.message }; }
    if (ui.replace) renderReplace();
  }
  function commitReplace() {
    const r = ui.replace;
    app.snapshot();
    const P = M.project;
    const rec = { id: r.editing || VC.uid('r'), clip: r.clip, s: r.s, e: r.e, kind: r.kind, media: r.media, at: r.at, how: r.how || 'manual' };
    if (r.editing) P.replacements = P.replacements.map(x => x.id === r.editing ? rec : x);
    else {
      // a new replacement of the same kind replaces any overlap of the same kind
      P.replacements = P.replacements.filter(x => !(x.clip === rec.clip && x.kind === rec.kind && x.s < rec.e && x.e > rec.s));
      P.replacements.push(rec);
    }
    ui.replace = null; ui.previewRep = null; ui.syncResult = null; ui.inPt = ui.outPt = null;
    app.select('rep', rec.id, false);
    app.changed({ noUndo: true });
  }

  // ======================= bin =======================
  function renderBin() {
    if (!M.project) return;
    const ids = Object.keys(M.project.media).filter(id => M.media[id]);
    const vids = ids.filter(id => M.media[id].kind === 'video'), auds = ids.filter(id => M.media[id].kind !== 'video');
    const item = id => {
      const m = M.media[id], u = M.usage(id), v = m.video;
      const meta = m.error ? `<span style="color:var(--err)">${esc(m.error)}</span>` : v ? `${v.width}×${v.height} · ${(v.codec || '').toUpperCase()} · ${Math.round(v.fps)} fps` : `${VC.fmtHMS(m.duration)} · ${(m.audio?.codec || '').toUpperCase()} ${Math.round((m.audio?.rate || 0) / 1000)} kHz`;
      let use = u.onTimeline ? `<span class="u-on">On timeline · #${u.onTimeline}</span>` : u.reps ? `<span class="u-rep">Used for ${u.reps} replaced part${u.reps > 1 ? 's' : ''}</span>` : '<span class="muted">Not used</span>';
      if (m.proxy && m.proxy.state === 'running') use += ` <span class="muted">· preview ${Math.round(m.proxy.pct * 100)}%</span>`;
      else if (m.proxy && m.proxy.state === 'queued') use += ' <span class="muted">· preview copy queued</span>';
      const sel = ui.binSel === id;
      let actions = '';
      if (sel) {
        actions = '<div class="bin-actions">';
        if (m.kind === 'video' && !u.onTimeline) actions += `<button class="xs" data-bin="add" data-id="${id}">Add to timeline</button>`;
        if (u.onTimeline) actions += `<button class="xs" data-bin="off" data-id="${id}">Take off timeline</button>`;
        if (!u.onTimeline && !u.reps) actions += `<button class="xs" data-bin="remove" data-id="${id}">Remove from project</button>`;
        actions += `<button class="xs" data-bin="reveal" data-id="${id}">Show in folder</button></div>`;
      }
      const thumb = m.kind === 'video' ? `background:${M.colorOf(id)}` : 'background:var(--chip)';
      return `<button class="mitem ${sel ? 'sel' : ''}" data-mitem="${id}" title="${esc(m.path)}"><div class="mthumb" style="${thumb}">${m.kind === 'video' ? '' : VC.icon.wave}<span class="d">${VC.fmtHMS(m.duration)}</span></div>
        <div class="mtext"><span class="n">${esc(m.name)}</span><span class="m">${meta}</span><span class="u">${use}</span></div></button>${actions}`;
    };
    $('#bin').innerHTML = `<button class="amber import-btn" data-act="import" data-tip="Import media|Add more videos or audio files to this project">${VC.ic('upload')}Import media</button>
      <div class="eyebrow" style="padding:6px 4px 4px">Video · ${vids.length} file${vids.length === 1 ? '' : 's'}</div>${vids.map(item).join('')}
      <div class="eyebrow" style="padding:12px 4px 4px">Audio · ${auds.length} file${auds.length === 1 ? '' : 's'}</div>${auds.map(item).join('') || '<div class="hint" style="padding:0 4px">No audio files.</div>'}`;
  }

  // ======================= status =======================
  function renderStatus() {
    if (!M.project) return;
    const vids = Object.values(M.media).filter(m => m.kind === 'video' && !m.error && m.proxy.state !== 'off');
    const ready = vids.filter(m => m.proxy.state === 'ready').length;
    const off = Object.values(M.media).filter(m => m.kind === 'video' && !m.error && m.proxy.state === 'off').length;
    $('#st-proxy').innerHTML = off ? `<span style="color:var(--ok)">● Preview copies off: ${off} file${off > 1 ? 's play' : ' plays'} the original</span>`
      : ready === vids.length ? `<span style="color:var(--ok)">● Preview copies ready (${ready} of ${vids.length})</span>`
      : `<span style="color:#FFD08A">● Making preview copies (${ready} of ${vids.length} ready) · originals play meanwhile</span>`;
    $('#st-len').innerHTML = `Timeline ${VC.fmtHMS(M.total)} → Final <b style="color:var(--text)">${VC.fmtHMS(M.finalTotal())}</b>`;
    const P = M.project;
    $('#st-counts').textContent = `${P.cuts.length} cuts · ${P.replacements.length} replaced · ${P.suggestions.length} suggestions · ${P.chapters.length} chapters`;
    const enc = M.info.encoder;
    $('#st-sys').textContent = `Version ${M.info.version || ''} · FFmpeg ${M.info.ffmpeg || ''} · Graphics card encoding: ${enc == null ? 'checking…' : enc ? enc.label : 'not available (using CPU)'}`;
  }

  // ======================= waves + polling =======================
  async function loadWave(id) {
    if (VC.waves[id] || waveLoading[id]) return waveLoading[id];
    waveLoading[id] = fetch(VC.mediaUrl(id, 'wave')).then(r => r.ok ? r.arrayBuffer() : null).then(b => {
      if (b) { VC.waves[id] = new Uint8Array(b); if (tl) { tl.dirty = true; tl.draw(); } }
      delete waveLoading[id];
    }).catch(() => { delete waveLoading[id]; });
    return waveLoading[id];
  }

  async function poll() {
    try {
      const r = await VC.api('/api/poll');
      let durChanged = false, proxyNew = false;
      for (const [id, s] of Object.entries(r.media)) {
        const m = M.media[id];
        if (!m) continue;
        if (Math.abs((m.duration || 0) - (s.duration || 0)) > 1e-3) { m.duration = s.duration; durChanged = true; }
        if (m.proxy.state !== 'ready' && s.proxy.state === 'ready') proxyNew = true;
        m.proxy = s.proxy; m.wave = s.wave;
        if (s.wave.state === 'ready' && !VC.waves[id]) loadWave(id);
      }
      for (const j of r.jobs) {
        if (ui.quietJob && j.id === ui.quietJob.id) onQuietJob(j);
        if (ui.sceneJob && j.id === ui.sceneJob.id) onSceneJob(j);
        if (ui.exportJob && j.id === ui.exportJob.id) onExportJob(j);
      }
      if (durChanged) app.changed({ noUndo: true, light: false });
      if (ui.screen === 'editor') {
        renderStatus();
        if (Object.values(M.media).some(m => m.proxy.state === 'running' || m.proxy.state === 'queued') || proxyNew) renderBin();
        if (proxyNew && player) { // switch from the original to the new preview copy at the same spot
          if (player.playing) player.apply(ui.t, true); else player.show(ui.t);
          updateClock();
        }
        if (!$('#ov-wait').hidden && player && !player.playing) player.show(ui.t);
      }
      if (ui.screen === 'import') renderImport();
      failures = 0;
    } catch (e) {
      // The app behind this window has stopped (closed from the taskbar, or the computer slept a long time).
      if (++failures >= 4) $('#stopped').hidden = false;
    }
  }
  let failures = 0;

  // ======================= quiet parts =======================
  async function openQuietScan() {
    ui.tab = 'suggestions'; ui.replace = null; renderTabs(); renderInspector();
    const db = parseFloat($('#q-db')?.value ?? -45), mn = parseFloat($('#q-min')?.value ?? 20);
    ui.qdb = isNaN(db) ? -45 : -Math.abs(db); ui.qmin = isNaN(mn) ? 20 : Math.max(1, mn);
    try {
      const r = await VC.api('/api/quiet', { project: M.project, db: ui.qdb, min: ui.qmin });
      ui.quietJob = { id: r.job, state: 'queued', pct: 0, message: 'Starting…' };
      renderInspector();
    } catch (e) { VC.toast(e.message); }
  }
  function onQuietJob(j) {
    const was = ui.quietJob.state;
    ui.quietJob = j;
    if (j.state === 'done' && was !== 'done') {
      app.snapshot();
      M.project.suggestions = [...M.project.suggestions.filter(s => s.kind === 'scene'), ...(j.result || []).map(s => ({ id: VC.uid('s'), ...s }))];
      ui.scanned = true;
      app.changed({ noUndo: true });
      VC.toast(M.project.suggestions.length ? `Found ${M.project.suggestions.length} quiet parts to review` : 'No long quiet parts found');
    } else if (j.state === 'error' && was !== 'error') { VC.toast('Could not scan: ' + j.error, 6000); renderInspector(); }
    else if (ui.tab === 'suggestions' && !ui.replace && j.state === 'running') renderInspector();
  }

  // ======================= scene changes =======================
  // Looks for sudden jumps in the picture (a recording paused and restarted, a camera switched off and on).
  // Found spots become suggestions to review; nothing is cut unless you choose to.
  async function openSceneScan() {
    ui.tab = 'suggestions'; ui.replace = null; renderTabs(); renderInspector();
    try {
      const r = await VC.api('/api/scenes', { project: M.project });
      ui.sceneJob = { id: r.job, state: 'queued', pct: 0, message: 'Starting…' };
      renderInspector();
    } catch (e) { VC.toast(e.message, 5000); }
  }
  function onSceneJob(j) {
    const was = ui.sceneJob.state;
    ui.sceneJob = j;
    if (j.state === 'done' && was !== 'done') {
      app.snapshot();
      const found = (j.result || []).map(s => ({ id: VC.uid('s'), kind: 'scene', ...s }));
      M.project.suggestions = [...M.project.suggestions.filter(s => s.kind !== 'scene'), ...found];
      app.changed({ noUndo: true });
      VC.toast(found.length ? `Found ${found.length} scene change${found.length > 1 ? 's' : ''} to review` : 'No sudden scene changes found', 3500);
    } else if (j.state === 'error' && was !== 'error') { VC.toast('Could not scan: ' + j.error, 6000); renderInspector(); }
    else if (ui.tab === 'suggestions' && !ui.replace && j.state === 'running') renderInspector();
  }

  // ======================= export dialog =======================
  const PRESETS = [['yt4k_h264', 'YouTube 4K', 'H.264, 45 Mbps · works everywhere', 45], ['yt4k_hevc', 'YouTube 4K, smaller file', 'HEVC, 25 Mbps · slower YouTube processing', 25],
    ['yt1080_h264', 'YouTube 1080p', 'H.264, 12 Mbps · quick to upload', 12], ['same', 'Same as the originals', 'same size and format as your clips', 0]];
  function openExport() {
    player.pause();
    if (!M.clipList.length) return VC.toast('Add some videos to the timeline first');
    if (!M.project.export.out_path) M.project.export.out_path = '';
    renderExport();
  }
  function srcMbps() {
    // Bitrate of the format that fills most of the timeline (export uses that format for everything).
    const by = {};
    for (const c of M.clipList) {
      const v = c.m && c.m.video; if (!v || !c.m.size) continue;
      const k = [v.codec, v.width, v.height, v.pix_fmt].join('|');
      const g = by[k] || (by[k] = { dur: 0, size: 0 });
      g.dur += c.m.duration || 0; g.size += c.m.size;
    }
    const best = Object.values(by).sort((a, b) => b.dur - a.dur)[0];
    return best ? best.size * 8 / Math.max(1, best.dur) / 1e6 : 0;
  }
  function renderExport() {
    const E = M.project.export, job = ui.exportJob;
    const mode = E.mode, fullOnly = mode !== 'full';
    const fin = M.finalTotal();
    const preset = PRESETS.find(p => p[0] === E.preset) || PRESETS[0];
    const mbps = fullOnly || preset[0] === 'same' ? srcMbps() : preset[3];
    const size = mbps * 1e6 * fin / 8;
    const timeTxt = mode === 'fast' ? 'about a minute or two' : mode === 'smart' ? 'a few minutes' : 'longest (every frame is re-made)';
    const running = job && ['queued', 'running'].includes(job.state);
    const done = job && job.state === 'done';
    let right;
    if (running) {
      right = `<div class="stack" style="margin-top:auto"><div class="row small" style="justify-content:space-between"><span>${esc(job.message || 'Starting…')}</span><span class="mono">${Math.round(job.pct * 100)}%</span></div>
        <div class="progress"><i style="width:${(job.pct * 100).toFixed(1)}%"></i></div><span class="small muted">${job.elapsed ? 'Running for ' + VC.fmtHMS(job.elapsed) : ''}</span>
        <button data-act="exp-cancel" style="justify-content:center">Cancel export</button></div>`;
    } else if (done) {
      const r = job.result || {};
      right = `<div class="stack" style="margin-top:auto"><span class="okline" style="font-size:14px">✓ Saved in ${VC.fmtHMS(job.elapsed)}</span>
        <span class="small" style="word-break:break-all">${esc(r.path)}</span>
        <span class="small muted">${r.frames_copied ? `${r.frames_encoded} frames re-encoded, ${r.frames_copied} copied untouched` : ''}${r.fallbacks && r.fallbacks.length ? `<br>Re-encoded fully (couldn't copy): ${esc(r.fallbacks.join(', '))}` : ''}</span>
        <button class="primary" data-act="exp-open" style="justify-content:center">Play the video</button><button data-act="exp-reveal" style="justify-content:center">Show in folder</button>
        ${r.chapters_txt ? '<button data-act="exp-chap" style="justify-content:center">Open chapter list</button>' : ''}<button data-act="exp-close" style="justify-content:center">Close</button></div>`;
    } else {
      right = `${job && job.state === 'error' ? `<div class="warnline">Export failed: ${esc(job.error)}</div>` : ''}${job && job.state === 'cancelled' ? '<div class="warnline">Export cancelled.</div>' : ''}
        <div class="stack" style="margin-top:auto"><button class="primary" data-act="exp-start" style="height:44px;justify-content:center">Start export</button><button data-act="exp-close" style="justify-content:center">Cancel</button></div>`;
    }
    const modes = [['smart', 'Smart (recommended)', 'Exact to the frame. Only a second or so at each cut or switch is re-encoded; the rest is copied untouched.'],
      ['full', 'Re-encode everything', 'Exact to the frame. Slowest. Use it to change size or format, or if Smart can’t match a file.'],
      ['fast', 'Fast', 'Nothing re-encoded. Cuts move to the nearest key frame, up to 1–2 seconds off.']];
    const ck = (k, label, dis, note) => `<label class="check" style="${dis ? 'opacity:.5' : ''}"><input type="checkbox" data-opt="${k}" ${E[k] ? 'checked' : ''} ${dis ? 'disabled' : ''}><span>${label}${note ? `<br><span class="small muted">${note}</span>` : ''}</span></label>`;
    $('#modal').innerHTML = `<div class="dialog" role="dialog" aria-labelledby="exp-h"><div class="dlg-head"><h2 id="exp-h">Export video</h2><div style="flex:1"></div>
      <button class="icon ghost" data-act="exp-close" aria-label="Close" ${running ? 'disabled' : ''}>${VC.icon.x}</button></div>
      <div class="row" style="align-items:stretch;flex-wrap:wrap">
      <div class="dlg-body" style="flex:999 1 480px;min-width:0;${running ? 'opacity:.5;pointer-events:none' : ''}">
        <div class="stack"><span class="eyebrow">How exact should cuts be?</span><div class="grid3">${modes.map(([k, a, b]) => `<button class="choice ${mode === k ? 'on' : ''}" data-mode="${k}"><b>${a}</b><span>${b}</span></button>`).join('')}</div></div>
        <div class="stack" style="${fullOnly ? 'opacity:.45' : ''}"><span class="eyebrow">Format</span>${PRESETS.map(([k, a, b, mb]) => `<button class="radio ${(fullOnly ? k === 'same' : E.preset === k) ? 'on' : ''}" data-preset="${k}" ${fullOnly ? 'disabled' : ''}><span class="o"></span><span style="flex:1"><b>${a}</b> <span class="muted">· ${b}</span></span><span class="small muted">${mb ? '≈ ' + VC.fmtSize(mb * 1e6 * fin / 8) : ''}</span></button>`).join('')}
          ${fullOnly ? `<span class="warnline">${mode === 'smart' ? 'Smart' : 'Fast'} keeps your camera's original format, so the format choice is turned off. Choose Re-encode everything to change it.</span>` : ''}</div>
        <div class="grid2"><div class="stack"><span class="eyebrow">Picture and sound</span><span class="small" style="color:var(--soft)">As set on the timeline: each clip's own${M.project.replacements.length ? `, except ${M.project.replacements.length} replaced part${M.project.replacements.length > 1 ? 's' : ''}` : ''}. Nothing is mixed.</span></div>
          <div class="stack"><label class="eyebrow" for="exp-out">Save to</label><div class="row gap"><input id="exp-out" class="field" style="flex:1;min-width:0;font-size:12px" value="${esc(E.out_path)}" placeholder="Choose where to save"><button data-act="exp-browse">Browse</button></div></div></div>
        <div class="stack"><span class="eyebrow">Clean-up</span>
          ${ck('loudnorm', 'Even out loudness', false, 'Slow on long videos. Turn ON if the recording sounds too quiet.')}
          ${ck('fades', 'Short sound fade at each cut, so there are no clicks')}
          ${ck('cfr', 'Steady frame rate · only for editing in another program', mode !== 'full', mode !== 'full' ? 'Needs Re-encode everything.' : '')}
          ${ck('chapters_txt', 'Also save the chapter list as a .txt file')}</div>
      </div>
      <div class="summary"><span class="eyebrow">Summary</span>
        <div class="kv"><span class="muted">Final length</span><b>${VC.fmtHMS(fin)}</b></div>
        <div class="kv"><span class="muted">Removed</span><span>${VC.fmtHMS(M.removedTotal())} in ${M.project.cuts.length} cuts</span></div>
        <div class="kv"><span class="muted">Clips joined</span><span>${M.clipList.length}</span></div>
        <div class="kv"><span class="muted">Replaced parts</span><span>${M.project.replacements.length}</span></div>
        <div class="kv"><span class="muted">Chapters</span><span>${M.project.chapters.length}</span></div>
        <div class="kv"><span class="muted">File size, about</span><b>${VC.fmtSize(size)}</b></div>
        <div class="kv"><span class="muted">Time</span><span>${timeTxt}</span></div>
        ${right}</div></div></div>`;
    $('#modal').hidden = false;
  }
  async function startExport() {
    const E = M.project.export;
    E.out_path = $('#exp-out').value.trim();
    if (!E.out_path) { await browseOut(); if (!M.project.export.out_path) return; }
    if (!/\.mp4$/i.test(E.out_path)) E.out_path += '.mp4';
    scheduleSave();
    try {
      const r = await VC.api('/api/export', { project: M.project, settings: E });
      ui.exportJob = { id: r.job, state: 'queued', pct: 0, message: 'Starting…' };
      renderExport();
    } catch (e) { VC.toast(e.message, 6000); }
  }
  async function browseOut() {
    const r = await VC.api('/api/pick', { what: 'save_video', current: $('#exp-out').value || (M.project.name + '.mp4') });
    if (r.paths && r.paths[0]) { M.project.export.out_path = r.paths[0]; scheduleSave(); renderExport(); }
  }
  function onExportJob(j) {
    ui.exportJob = j;
    if (!$('#modal').hidden && $('#modal').querySelector('#exp-h')) renderExport();
    else if (j.state === 'done') VC.toast('Export finished: ' + (j.result?.path || ''), 6000);
  }

  // ======================= help =======================
  function openHelp() {
    const keys = [['Space', 'Play / pause'], ['L', 'Play faster (1×, 2×, 4×)'], ['K', 'Pause'], ['J', 'Back 5 seconds'], ['← / →', 'One frame back / forward'], ['Ctrl + ← / →', '1 second back / forward'], ['Shift + ← / →', '5 seconds back / forward'], ['Page Up / Page Down', '30 seconds back / forward (hold to keep going)'],
      ['↑ / ↓', 'Previous / next edit point'], ['I / O', 'Mark in / mark out'], ['X', 'Cut the marked part (or accept the selected suggestion)'], ['R', 'Replace the marked part with another file'],
      ['M', 'Add a chapter here'], ['Enter', 'Accept the selected suggestion'], ['Delete', 'Restore / remove what is selected'], ['Esc', 'Clear marks and selection'],
      ['G', 'Go to a time: type it in the time box, then Enter'], ['Ctrl + click', 'Pick several cuts (then Delete)'],
      ['Home / End', 'Start / end of timeline'], ['+ / −', 'Zoom timeline in / out'], ['\\', 'Fit whole timeline'], ['Ctrl + wheel', 'Zoom timeline at the mouse'], ['Ctrl + Z / Y', 'Undo / redo'], ['Ctrl + S', 'Save'], ['Ctrl + Shift + S', 'Save as a new project']];
    $('#modal').innerHTML = `<div class="dialog" style="max-width:620px"><div class="dlg-head"><h2>Keyboard shortcuts</h2><div style="flex:1"></div><button class="icon ghost" data-act="modal-close" aria-label="Close">${VC.icon.x}</button></div>
      <div class="dlg-body"><div class="keys">${keys.map(([k, d]) => `<kbd>${k}</kbd><span>${d}</span>`).join('')}</div></div></div>`;
    $('#modal').hidden = false;
  }

  // ======================= screens =======================
  function show(screen) {
    ui.screen = screen;
    for (const s of ['start', 'import', 'editor']) $('#' + s).hidden = s !== screen;
    if (screen === 'editor') {
      $('#proj-name').value = M.project.name || '';
      M.rebuild(); renderTabs(); renderInspector(); renderBin(); renderStatus();
      requestAnimationFrame(() => { fitFrame(); tl.resize(); if (tl.pps <= tl.minPps + 1e-9) tl.fit(); app.syncZoom(); player.show(ui.t); updateClock(); });
      showSaveState();
    }
    if (screen === 'start') renderStart();
    if (screen === 'import') renderImport();
  }

  function adopt(st) {
    M.project = st.project; M.path = st.path; M.media = st.media || {}; M.info = st.info || {}; M.recent = st.recent || []; M.settings = st.settings || M.settings || {};
    // The server says if its copy already has edits that aren't in the project file (e.g. after a reload).
    savedSig = st.dirty ? '?' : sig(M.project);
    if (M.project) M.rebuild();
  }

  function renderStart() {
    const list = M.recent || [];
    $('#recent-list').innerHTML = list.length ? list.map(r => `<button class="recent" data-recent="${esc(r.path)}"><div class="thumb"></div><div class="stack" style="gap:3px;min-width:0">
      <b>${esc(r.name || r.path.split(/[\\/]/).pop())}</b><span class="small muted">${r.clips} clip${r.clips === 1 ? '' : 's'}${r.length ? ' · ' + VC.fmtHMS(r.length) : ''} · ${new Date(r.opened * 1000).toLocaleDateString()}</span></div></button>`).join('')
      : '<div class="hint">No projects yet.</div>';
    const ni = $('#new-name');
    if (!ni.value) ni.value = '';
    ni.focus();
  }

  function renderImport() {
    if (!M.project) return;
    $('#imp-title').textContent = M.project.name || 'Add your files';
    const ids = Object.keys(M.project.media).filter(id => M.media[id]);
    $('#imp-count').textContent = ids.length ? `${ids.length} file${ids.length === 1 ? '' : 's'}` : '';
    $('#imp-list').innerHTML = ids.map(id => {
      const m = M.media[id], u = M.usage(id);
      const meta = m.video ? `${m.video.height >= 2160 ? '4K' : m.video.height + 'p'} · ${Math.round(m.video.fps)} fps · ${VC.fmtHMS(m.duration)}` : `Audio · ${VC.fmtHMS(m.duration)}`;
      const p = m.proxy || {};
      const pct = p.state === 'ready' ? 100 : Math.round((p.pct || 0) * 100);
      const st = m.error ? [m.error, '#FF9B9B'] : p.state === 'ready' ? ['Ready', 'var(--ok)'] : p.state === 'running' ? [`Making preview copy · ${pct}%`, '#A9C6FF']
        : p.state === 'error' ? ['Preview copy failed', '#FF9B9B'] : p.state === 'off' ? ['Ready · plays the original', 'var(--ok)'] : ['Preview copy waiting its turn', 'var(--muted)'];
      const place = m.kind === 'video' ? `<button class="xs" data-place="${id}" style="width:130px;justify-content:center;${u.onTimeline ? 'border-color:var(--accent);color:#A9C6FF' : ''}">${u.onTimeline ? 'On timeline' : 'Media list only'}</button>` : '<span class="small muted" style="width:130px;text-align:center">Media list only</span>';
      return `<div class="frow"><span class="swatch" style="background:${M.colorOf(id)}"></span><span class="nm" title="${esc(m.path)}">${esc(m.name)}</span><span class="mt">${meta}</span>
        <div class="bar6"><i style="width:${pct}%;background:${p.state === 'ready' ? 'var(--ok)' : 'var(--accent)'}"></i></div><span class="st" style="color:${st[1]}">${esc(st[0])}</span>${place}</div>`;
    }).join('') || '<div class="frow muted">No files yet.</div>';
    // Preview-copy choice, with a time estimate for what's left (about 8 s of 4K per second on Quick Sync).
    const on = M.project.previews !== false;
    $('#imp-previews').checked = on;
    $('#imp-parallel').value = String((M.settings && M.settings.parallel) || 2);
    $('#imp-parallel-row').hidden = !on;
    const left = ids.map(id => M.media[id]).filter(m => m.kind === 'video' && !m.error && m.proxy && m.proxy.state !== 'ready')
      .reduce((a, m) => a + (m.duration || 0) * (1 - (m.proxy.state === 'running' ? m.proxy.pct || 0 : 0)), 0);
    // Measured on Quick Sync with 4K H.264: 1 at a time = 1x, 2 = 1.3x, 4 = 1.45x (about 8 s/s at 2 on real files).
    const par = (M.settings && M.settings.parallel) || 2;
    const rate = M.info.encoder === false ? 3 : par >= 4 ? 9 : par >= 2 ? 8 : 6.2;
    const mins = left / rate / 60;
    $('#imp-preview-row').hidden = !ids.some(id => M.media[id].kind === 'video');
    $('#imp-preview-time').textContent = !left ? '· all done' : `· about ${mins < 1 ? 'a minute' : Math.ceil(mins) + ' min'}${on ? ' left' : ''}`;
    $('#imp-editor-hint').textContent = on && left ? 'You can start editing right away; the original files play until their copies are ready.' : 'You can start editing right away.';
  }

  async function setPreviews(on) {
    try {
      const r = await VC.api('/api/previews', { on });
      M.project.previews = r.previews; showSaveState();
      for (const [id, s] of Object.entries(r.media)) if (M.media[id]) M.media[id].proxy = s.proxy;
      if (!on) VC.toast('Preview copies off: the editor plays your original files', 3500);
      renderImport();
    } catch (e) { VC.toast(e.message, 5000); renderImport(); }
  }

  function sortClips(how) {
    const P = M.project, keys = Object.keys(P.media);
    const k = c => { const m = M.media[c.media];
      if (how === 'name') return m.name.toLowerCase();
      if (how === 'added') return String(keys.indexOf(c.media)).padStart(6, '0');
      return (m.created || '') + '|' + m.name.toLowerCase(); };
    app.snapshot();
    P.clips.sort((a, b) => k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0);
    app.changed({ noUndo: true });
    renderImport();
  }

  async function addMedia(pick) {
    try {
      VC.toast('Choose files in the window that just opened', 2500);
      const st = await VC.api('/api/media/add', { pick, timeline: true, project: M.project });
      // server owns media + may append clips: take its project but keep our unsaved edits to other fields
      const mine = M.project;
      adopt(st);
      if (mine) for (const k of ['cuts', 'replacements', 'chapters', 'suggestions', 'name']) M.project[k] = mine[k];
      if (st.errors && st.errors.length) VC.toast('Some files could not be added: ' + st.errors.join('; '), 7000);
      else if (st.added && st.added.length) VC.toast(`Added ${st.added.length} file${st.added.length > 1 ? 's' : ''}`);
      app.changed({ noUndo: true });
      if (ui.screen === 'import') renderImport();
    } catch (e) { VC.toast(e.message, 6000); }
  }

  // ======================= events =======================
  function wire() {
    tl = VC.tl = new VC.Timeline($('#tl'), $('#tl-scroll'), $('#tl-spacer'));
    player = VC.player = new VC.Player($('#vid'), $('#aud'));
    new ResizeObserver(fitFrame).observe($('#stage'));

    $('#btn-create').onclick = async () => {
      const name = $('#new-name').value.trim() || 'Untitled project';
      try { adopt(await VC.api('/api/project/new', { name })); undoStack.length = redoStack.length = 0; show('import'); } catch (e) { VC.toast(e.message, 5000); }
    };
    $('#new-name').addEventListener('keydown', e => { if (e.key === 'Enter') $('#btn-create').click(); });
    $('#btn-open-project').onclick = async () => {
      try { const st = await VC.api('/api/project/open', {}); if (st.cancelled) return; adopt(st); undoStack.length = redoStack.length = 0; ui.t = 0; show('editor'); offerRecovery(st); } catch (e) { VC.toast(e.message, 5000); }
    };
    $('#recent-list').onclick = async e => {
      const b = e.target.closest('[data-recent]'); if (!b) return;
      try { const st = await VC.api('/api/project/open', { path: b.dataset.recent }); adopt(st); undoStack.length = redoStack.length = 0; ui.t = 0; show('editor'); offerRecovery(st); } catch (er) { VC.toast(er.message, 5000); }
    };
    $('#btn-add-files').onclick = () => addMedia('files');
    $('#btn-add-folder').onclick = () => addMedia('folder');
    $('#imp-order').onchange = e => sortClips(e.target.value);
    $('#imp-previews').onchange = e => setPreviews(e.target.checked);
    $('#imp-parallel').onchange = async e => {
      try { M.settings = (await VC.api('/api/settings', { parallel: +e.target.value })).settings; }
      catch (er) { VC.toast(er.message, 5000); }
    };
    $('#imp-list').onclick = e => {
      const b = e.target.closest('[data-place]'); if (!b) return;
      const id = b.dataset.place, P = M.project;
      app.snapshot();
      if (P.clips.some(c => c.media === id)) {
        const gone = P.clips.filter(c => c.media === id).map(c => c.id);
        P.clips = P.clips.filter(c => c.media !== id);
        P.cuts = P.cuts.filter(k => !gone.includes(k.clip)); P.replacements = P.replacements.filter(r => !gone.includes(r.clip));
        P.chapters = P.chapters.filter(h => !gone.includes(h.clip)); P.suggestions = P.suggestions.filter(s => !gone.includes(s.clip));
      } else P.clips.push({ id: VC.uid('c'), media: id });
      app.changed({ noUndo: true }); renderImport();
    };
    $('#btn-to-editor').onclick = () => show('editor');
    $('#btn-home').onclick = async () => {
      player.pause();
      if (!(await confirmLeave())) return;
      try { adopt(await VC.api('/api/state')); } catch (e) { /* ignore */ }
      show('start');
    };
    $('#btn-save').onclick = () => saveNow();
    $('#btn-saveas').onclick = () => saveNow(true);
    $('#btn-theme').onclick = () => setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
    $('#btn-skip').onclick = () => setSkip(!ui.skip);
    // Time box: click (or press G), type a time, Enter. 1:05:30 · 95 (seconds) · +30 / -1:00 from here.
    const tin = $('#tc-in');
    tin.addEventListener('focus', () => { tin.select(); $('#tc-sub').textContent = 'Type 1:05:30, 95, +30 or -1:00, then Enter'; });
    tin.addEventListener('blur', () => updateClock());
    tin.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation();
        const v = VC.parseJump(tin.value, ui.t);
        if (v == null) { VC.toast('Type a time like 1:05:30, 95, +30 or -1:00'); tin.select(); return; }
        tin.blur(); app.seek(v);
      } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); tin.blur(); }
    });
    // Clip bar: click or drag inside the clip that's showing.
    $('#cb-trk').addEventListener('pointerdown', e => {
      const L = M.locate(ui.t); if (!L || e.button !== 0) return;
      const c = L.c, trk = e.currentTarget;
      const go = ev => { const r = trk.getBoundingClientRect(); app.seek(c.start + Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * Math.max(0, c.dur - 0.01)); };
      go(e); trk.setPointerCapture(e.pointerId);
      const mv = ev => go(ev), up = () => { trk.removeEventListener('pointermove', mv); trk.removeEventListener('pointerup', up); };
      trk.addEventListener('pointermove', mv); trk.addEventListener('pointerup', up);
    });
    $('#btn-undo').onclick = () => app.undo();
    $('#btn-redo').onclick = () => app.redo();
    $('#btn-help').onclick = openHelp;
    $('#btn-export').onclick = openExport;
    // Export dialog: remember each choice in the project's export settings (what the export actually uses).
    $('#modal').addEventListener('click', e => {
      if (!$('#exp-h')) return;
      const md = e.target.closest('[data-mode]'), pr = e.target.closest('[data-preset]');
      if (!md && !(pr && !pr.disabled)) return;
      const E = M.project.export;
      E.out_path = ($('#exp-out') && $('#exp-out').value.trim()) || E.out_path;
      if (md) E.mode = md.dataset.mode;
      if (pr) E.preset = pr.dataset.preset;
      showSaveState(); scheduleSave(); renderExport();
    });
    $('#modal').addEventListener('change', e => {
      if (!$('#exp-h')) return;
      const k = e.target.dataset && e.target.dataset.opt;
      if (k) { M.project.export[k] = e.target.checked; showSaveState(); scheduleSave(); }
    });
    $('#modal').addEventListener('input', e => {
      if (e.target.id === 'exp-out') { M.project.export.out_path = e.target.value; showSaveState(); scheduleSave(); }
    });
    $('#proj-name').addEventListener('change', e => { M.project.name = e.target.value.trim() || 'Untitled project'; scheduleSave(); });
    $('#zoom').oninput = e => { const lo = Math.log(tl.minPps), hi = Math.log(tl.maxPps); tl.setZoom(Math.exp(lo + (hi - lo) * e.target.value / 1000)); };

    // ⏪ / ⏩: jump 30 s on press; keep holding to keep jumping 30 s at a time.
    let holdTimer = null;
    const stopHold = () => { clearTimeout(holdTimer); clearInterval(holdTimer); holdTimer = null; };
    document.addEventListener('pointerdown', e => {
      const b = e.target.closest('[data-hold]');
      if (!b || e.button !== 0) return;
      const dt = b.dataset.act === 'back30' ? -30 : 30;
      cmd.step(dt);
      stopHold();
      holdTimer = setTimeout(() => { holdTimer = setInterval(() => cmd.step(dt), 300); }, 450);
      try { b.setPointerCapture(e.pointerId); } catch (er) { /* release still ends the hold */ }
    });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) document.addEventListener(ev, stopHold);
    window.addEventListener('blur', stopHold);

    document.addEventListener('click', e => {
      const a = e.target.closest('[data-act]');
      if (!a) return;
      const id = a.dataset.id, act = a.dataset.act;
      const P = M.project;
      switch (act) {
        case 'play': player.toggle(); break;
        case 'back1': cmd.frame(-1); break; case 'fwd1': cmd.frame(1); break;
        case 'back1s': cmd.step(-1); break; case 'fwd1s': cmd.step(1); break;
        case 'back5': cmd.step(-5); break; case 'fwd5': cmd.step(5); break;
        case 'back30': case 'fwd30': if (e.detail === 0) cmd.step(act === 'back30' ? -30 : 30); break; // mouse is handled by hold-to-repeat
        case 'prev-edit': cmd.edit(-1); break; case 'next-edit': cmd.edit(1); break;
        case 'in': cmd.markIn(); break; case 'out': cmd.markOut(); break;
        case 'cut': cmd.cut(); break; case 'replace': cmd.replace(); break; case 'chapter': cmd.chapter(); break;
        case 'zoom-in': tl.setZoom(tl.pps * 1.6); break; case 'zoom-out': tl.setZoom(tl.pps / 1.6); break; case 'fit': tl.fit(); break;
        case 'find-quiet': case 'scan': openQuietScan(); break;
        case 'find-scenes': openSceneScan(); break;
        case 'import': show('import'); break;
        case 'restore': { const ids = id.split(','); app.snapshot(); P.cuts = P.cuts.filter(k => !ids.includes(k.id)); ui.sel = null; ui.multi = new Set(); app.changed({ noUndo: true }); break; }
        case 'play-edges': { const k = P.cuts.find(x => x.id === id); const c = M.clipById[k.clip]; setSkip(true); app.seek(c.start + k.s - 3); player.play(); setTimeout(() => player.pause(), 6500); break; }
        case 'accept': cmd.accept(id); break; case 'dismiss': cmd.dismiss(id); break; case 'accept-all': cmd.acceptAll(); break;
        case 'preview-sugg': { const s = P.suggestions.find(x => x.id === id); const c = M.clipById[s.clip]; app.select('sugg', id); setSkip(false); app.seek(c.start + Math.max(0, s.s - (s.kind === 'scene' ? 3 : 0))); player.play(); break; }
        case 'edit-rep': cmd.replace(P.replacements.find(r => r.id === id)); break;
        case 'del-rep': app.snapshot(); P.replacements = P.replacements.filter(r => r.id !== id); ui.sel = null; app.changed({ noUndo: true }); break;
        case 'goto-chap': { const h = P.chapters.find(x => x.id === id); app.select('chap', id); app.seek(M.clipById[h.clip].start + h.t); break; }
        case 'del-chap': app.snapshot(); P.chapters = P.chapters.filter(h => h.id !== id); ui.sel = null; app.changed({ noUndo: true }); break;
        case 'copy-desc': navigator.clipboard.writeText($('#desc').textContent).then(() => VC.toast('Chapter list copied: paste it into the YouTube description')); break;
        case 'sync': runSync(); break;
        case 'sync-use': setRepAt(ui.syncResult.at, 'matched'); ui.syncResult = null; renderReplace(); break;
        case 'sync-keep': ui.syncResult = null; renderReplace(); break;
        case 'rep-listen': { const r = ui.replace; ui.previewRep = { ...r, id: '__preview' }; const c = M.clipById[r.clip]; app.seek(c.start + Math.max(0, r.s - 2)); player.play(); break; }
        case 'rep-cancel': ui.syncResult = null; closeReplace(); break;
        case 'rep-ok': commitReplace(); break;
        case 'exp-start': startExport(); break;
        case 'exp-browse': browseOut(); break;
        case 'exp-cancel': if (ui.exportJob) VC.api('/api/job/cancel', { id: ui.exportJob.id }); break;
        case 'exp-close': case 'modal-close': $('#modal').hidden = true; if (ui.exportJob && ['done', 'error', 'cancelled'].includes(ui.exportJob.state)) ui.exportJob = null; break;
        case 'exp-open': VC.api('/api/open', { path: ui.exportJob.result.path }); break;
        case 'exp-reveal': VC.api('/api/reveal', { path: ui.exportJob.result.path }); break;
        case 'exp-chap': VC.api('/api/open', { path: ui.exportJob.result.chapters_txt }); break;
      }
    });

    // inspector: tabs, card picking, inputs
    $('#tabs').onclick = e => { const b = e.target.closest('[data-tab]'); if (!b) return; ui.tab = b.dataset.tab; ui.replace = null; ui.previewRep = null; renderTabs(); renderInspector(); };
    $('#insp').addEventListener('click', e => {
      if (e.target.closest('button, input')) {
        const rk = e.target.closest('[data-rk]'), rm = e.target.closest('[data-rm]'), nd = e.target.closest('[data-nudge]');
        if (rk) { ui.replace.kind = rk.dataset.rk; ui.syncResult = null; renderReplace(); }
        if (rm) { ui.replace.media = rm.dataset.rm; ui.syncResult = null; renderReplace(); }
        if (nd) setRepAt(ui.replace.at + parseFloat(nd.dataset.nudge), 'manual');
        return;
      }
      const card = e.target.closest('[data-card]');
      if (card && card.dataset.pick) {
        const id = card.dataset.card, type = card.dataset.pick, P = M.project;
        const item = (type === 'cut' ? P.cuts : type === 'sugg' ? P.suggestions : P.replacements).find(x => x.id === id);
        const add = e.ctrlKey || e.metaKey;
        app.select(type, id, true, add);
        if (item && !add) app.seek(M.clipById[item.clip].start + item.s);
      }
    });
    $('#insp').addEventListener('focusin', e => { if (e.target.matches('[data-note],[data-title]')) app.snapshot(); });
    $('#insp').addEventListener('input', e => {
      const P = M.project;
      if (e.target.dataset.note) { const ids = e.target.dataset.note.split(','); P.cuts.filter(x => ids.includes(x.id)).forEach(k => { k.note = e.target.value; }); tl.dirty = true; tl.draw(); showSaveState(); scheduleSave(); }
      if (e.target.dataset.title) {
        const h = P.chapters.find(x => x.id === e.target.dataset.title);
        if (h) { h.title = e.target.value; tl.dirty = true; tl.draw(); showSaveState(); scheduleSave(); const d = $('#desc');
          if (d) d.textContent = P.chapters.map(c => ({ c, out: M.finalAt(c.clip, c.t) })).sort((a, b) => a.out - b.out).map(x => `${VC.fmtHMS(x.out)} ${x.c.title}`).join('\n'); }
      }
    });
    $('#insp').addEventListener('change', e => {
      if (e.target.id === 'rep-at') { const v = VC.parseTime(e.target.value); if (v != null) setRepAt(v, 'manual'); else e.target.value = VC.fmtPrecise(ui.replace.at); }
      if (e.target.id === 'q-db') ui.qdb = -Math.abs(parseFloat(e.target.value) || 45);
      if (e.target.id === 'q-min') ui.qmin = Math.max(1, parseFloat(e.target.value) || 20);
    });
    $('#insp').addEventListener('pointerdown', e => {
      const strip = e.target.closest('#rep-strip'); if (!strip) return;
      const src = M.media[ui.replace.media]; if (!src) return;
      const set = ev => { const r = strip.getBoundingClientRect(); setRepAt((ev.clientX - r.left) / r.width * src.duration, 'manual'); };
      set(e); strip.setPointerCapture(e.pointerId);
      const mv = ev => set(ev); const up = () => { strip.removeEventListener('pointermove', mv); strip.removeEventListener('pointerup', up); };
      strip.addEventListener('pointermove', mv); strip.addEventListener('pointerup', up);
    });

    // bin
    $('#bin').addEventListener('click', async e => {
      const a = e.target.closest('[data-bin]');
      if (a) {
        const id = a.dataset.id, P = M.project;
        if (a.dataset.bin === 'add') { app.snapshot(); P.clips.push({ id: VC.uid('c'), media: id }); app.changed({ noUndo: true }); }
        if (a.dataset.bin === 'off') {
          app.snapshot(); const gone = P.clips.filter(c => c.media === id).map(c => c.id);
          P.clips = P.clips.filter(c => c.media !== id);
          P.cuts = P.cuts.filter(k => !gone.includes(k.clip)); P.replacements = P.replacements.filter(r => !gone.includes(r.clip));
          P.chapters = P.chapters.filter(h => !gone.includes(h.clip)); P.suggestions = P.suggestions.filter(s => !gone.includes(s.clip));
          app.changed({ noUndo: true }); VC.toast('Taken off the timeline (Ctrl+Z to undo)');
        }
        if (a.dataset.bin === 'remove') { await autosave(); try { const st = await VC.api('/api/media/remove', { id }); adopt(st); ui.binSel = null; app.changed({ noUndo: true }); } catch (er) { VC.toast(er.message); } }
        if (a.dataset.bin === 'reveal') VC.api('/api/reveal', { path: M.media[id].path });
        return;
      }
      const it = e.target.closest('[data-mitem]');
      if (it) { ui.binSel = ui.binSel === it.dataset.mitem ? null : it.dataset.mitem; renderBin(); }
    });
    $('#bin').addEventListener('dblclick', e => {
      const it = e.target.closest('[data-mitem]'); if (!it) return;
      const c = M.clipList.find(c => c.media === it.dataset.mitem); if (c) app.seek(c.start);
    });

    // keyboard
    document.addEventListener('keydown', e => {
      if (ui.screen !== 'editor') return;
      const k = e.key, ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && k.toLowerCase() === 's' && $('#modal').hidden) { e.preventDefault(); saveNow(e.shiftKey); return; }
      if (e.target.matches && e.target.matches('input, textarea, select')) { if (e.key === 'Escape' || e.key === 'Enter') e.target.blur(); return; }
      if (!$('#modal').hidden) { if (e.key === 'Escape' && !recoveryPending) { $('#modal').hidden = true; $('#modal').onclick = null; } return; }
      if (ctrl && k.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? app.redo() : app.undo(); return; }
      if (ctrl && k.toLowerCase() === 'y') { e.preventDefault(); app.redo(); return; }
      if (ctrl && (k === 'ArrowLeft' || k === 'ArrowRight')) { e.preventDefault(); cmd.step(k === 'ArrowLeft' ? -1 : 1); return; }
      if (ctrl) return;
      const map = {
        ' ': () => player.toggle(), k: () => player.pause(), l: () => player.faster(), j: () => cmd.step(-5),
        ArrowLeft: () => e.shiftKey ? cmd.step(-5) : cmd.frame(-1), ArrowRight: () => e.shiftKey ? cmd.step(5) : cmd.frame(1),
        PageUp: () => cmd.step(-30), PageDown: () => cmd.step(30),
        ArrowUp: () => cmd.edit(-1), ArrowDown: () => cmd.edit(1),
        i: cmd.markIn, o: cmd.markOut, x: cmd.cut, r: () => cmd.replace(), m: cmd.chapter,
        Delete: cmd.deleteSel, Backspace: cmd.deleteSel,
        Enter: () => { if (ui.sel && ui.sel.type === 'sugg') cmd.accept(ui.sel.id); },
        Escape: () => { if (ui.replace) return closeReplace(); cmd.clearMarks(); app.select(null); },
        Home: () => app.seek(0), End: () => app.seek(M.total),
        '+': () => tl.setZoom(tl.pps * 1.6), '=': () => tl.setZoom(tl.pps * 1.6), '-': () => tl.setZoom(tl.pps / 1.6), '\\': () => tl.fit(),
        '?': openHelp, g: () => { player.pause(); $('#tc-in').focus(); },
      };
      const fn = map[k] || map[k.toLowerCase()];
      if (fn) { e.preventDefault(); fn(); }
    });
    // Closing the window: keep the recovery copy current, and ask (the browser's "Leave site?") if edits aren't saved.
    window.addEventListener('beforeunload', e => {
      if (!M.project || recoveryPending) return;
      fetch('/api/project/autosave', { method: 'POST', keepalive: true, headers: { 'X-Token': window.VC_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ project: M.project, clean: !isDirty() }) });
      if (isDirty()) { e.preventDefault(); e.returnValue = ''; }
    });
    window.addEventListener('resize', layoutMode);
  }

  // ======================= boot =======================
  async function boot() {
    document.querySelectorAll('i[data-ic]').forEach(i => { i.outerHTML = VC.ic(i.dataset.ic, 18); });
    // Name styled like the banner: KAAT-JOD big in pink, ZAT-PAT smaller in lime.
    document.querySelectorAll('.appname').forEach(el => { el.innerHTML = '<span class="kj">Kaat-Jod</span> <span class="zp">Zat-Pat</span>'; el.setAttribute('aria-label', VC.APP_NAME); });
    document.title = VC.APP_NAME;
    let th = 'dark'; try { th = localStorage.getItem('vc-theme') || 'dark'; } catch (e) { /* private window */ }
    document.documentElement.dataset.theme = th;
    layoutMode();
    wire();
    app.playState(false);
    try {
      const st = await VC.api('/api/state');
      adopt(st);
      show(st.project ? 'editor' : 'start');
    } catch (e) { $('#stopped').hidden = false; return; }
    setInterval(poll, 1000);
  }
  boot();
})();
