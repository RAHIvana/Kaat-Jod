// Preview playback. One <video> shows the picture source, one <audio> plays a replaced sound source.
// The timeline clock follows whichever element is producing the sound.
(() => {
  class Player {
    constructor(vid, aud) {
      this.vid = vid; this.aud = aud;
      this.playing = false; this.rate = 1;
      this.seg = null; this.anchor = null;
      this.lastWall = 0;
      this.noSource = {}; // originals the browser couldn't play
      for (const el of [vid, aud]) el.addEventListener('error', () => {
        const [mid, kind] = (el.dataset.k || ':').split(':');
        if (kind === 'source' && mid) { this.noSource[mid] = true; el.dataset.k = ''; el.dataset.m = ''; this.apply(VC.ui.t, true); }
      });
      requestAnimationFrame(this.loop.bind(this));
    }
    get M() { return VC.M; }

    // What to play for a file: the preview copy once it's made, the original file until then.
    kindFor(mid) {
      const m = this.M.media[mid];
      if (!m || m.error) return null;
      if (m.proxy && m.proxy.state === 'ready') return 'proxy';
      if (this.noSource[mid]) return null;
      if (m.kind === 'video') return m.video && ['h264', 'hevc'].includes(m.video.codec) ? 'source' : null;
      return 'source';
    }
    ready(mid) { return !!this.kindFor(mid); }
    usingOriginal(mid) { return this.kindFor(mid) === 'source'; }

    // Returns true when the element got a new file (so the caller must seek).
    setSrc(el, mid) {
      const kind = this.kindFor(mid), key = mid + ':' + kind;
      if (el.dataset.k === key) return false;
      el.dataset.k = key; el.dataset.m = mid;
      el.src = VC.mediaUrl(mid, kind);
      el.playbackRate = this.rate;
      return true;
    }
    seekEl(el, time, force) {
      if (!isFinite(time)) return;
      if (force || Math.abs(el.currentTime - time) > 0.06) {
        try { el.currentTime = Math.max(0, time); } catch (e) { /* not loaded yet */ }
      }
    }

    // Point the elements at timeline time t.
    apply(t, force) {
      const s = this.M.segmentAt(t);
      this.seg = s;
      const vid = this.vid, aud = this.aud;
      const wait = document.getElementById('ov-wait');
      let master = null;
      if (s && s.pic) {
        if (this.ready(s.pic.media)) {
          const fresh = this.setSrc(vid, s.pic.media);
          this.seekEl(vid, s.pic.time, force || fresh);
          wait.hidden = true;
          master = vid;
        } else {
          const m = this.M.media[s.pic.media];
          wait.hidden = false;
          wait.textContent = m && m.proxy && m.proxy.state === 'error' ? 'Could not make a preview copy of this file.'
            : `This file can't play until its preview copy is made… ${Math.round(((m && m.proxy && m.proxy.pct) || 0) * 100)}%`;
          vid.pause();
        }
      } else { wait.hidden = false; wait.textContent = this.M.clipList.length ? '' : 'Add videos to start'; vid.pause(); }
      const sameSound = s && s.snd && s.pic && s.snd.media === s.pic.media && Math.abs(s.snd.time - s.pic.time) < 0.03;
      if (sameSound) {
        vid.muted = false; aud.pause();
      } else {
        vid.muted = true;
        const sm = s && s.snd && this.M.media[s.snd.media];
        if (sm && sm.has_audio && this.ready(s.snd.media)) {
          const fresh = this.setSrc(aud, s.snd.media);
          this.seekEl(aud, s.snd.time, force || fresh);
          master = aud;
        } else aud.pause();
      }
      this.master = master;
      this.anchor = master ? { t, mt: master === vid ? s.pic.time : s.snd.time } : null;
      if (this.playing) {
        if (master === vid || (s && s.pic && this.ready(s.pic.media))) vid.play().catch(() => {});
        if (master === aud) aud.play().catch(() => {});
      }
    }

    play() {
      if (this.playing) return;
      this.playing = true;
      this.lastWall = performance.now();
      if (VC.ui.t >= this.M.total - 0.05) VC.ui.t = 0;
      this.apply(VC.ui.t, true);
      VC.app.playState(true);
    }
    pause() {
      if (!this.playing) return;
      this.playing = false;
      this.vid.pause(); this.aud.pause();
      const m = this.master, s = this.seg;
      if (m && this.anchor && s && !m.seeking) { // land the clock on the frame that is showing
        const t = this.anchor.t + (m.currentTime - this.anchor.mt);
        if (t >= this.anchor.t - 0.05 && t <= s.end + 0.05) VC.app.setTime(Math.max(0, Math.min(t, s.end)), true);
      }
      this.rate = 1; this.vid.playbackRate = 1; this.aud.playbackRate = 1;
      VC.app.playState(false);
    }
    toggle() { this.playing ? this.pause() : this.play(); }
    faster() {
      if (!this.playing) { this.rate = 1; this.play(); return; }
      this.rate = this.rate >= 4 ? 1 : this.rate * 2;
      this.vid.playbackRate = this.rate; this.aud.playbackRate = this.rate;
      VC.toast(`Playing at ${this.rate}×`, 900);
    }

    // When paused: show the frame at t.
    show(t) { if (!this.playing) this.apply(t, false); }

    loop(now) {
      requestAnimationFrame(this.loop.bind(this));
      if (!this.playing) { this.lastWall = now; return; }
      const dtWall = Math.min(0.25, (now - this.lastWall) / 1000);
      this.lastWall = now;
      const M = this.M, s = this.seg;
      let t;
      const m = this.master;
      if (m && this.anchor && !m.paused && !m.seeking && m.readyState >= 2) {
        // The playing element is the clock. It only moves forward from the anchor; never step back.
        t = Math.max(VC.ui.t, this.anchor.t + (m.currentTime - this.anchor.mt));
      } else {
        t = VC.ui.t + dtWall * this.rate;
      }
      let reapply = false;
      if (!s || t >= s.end - 0.005) { t = s ? Math.max(t, s.end) : t; reapply = true; }
      if (VC.ui.skip) {
        const cut = M.cutAt(t);
        if (cut) { t = cut.e + 0.001; reapply = true; }
      }
      if (t >= M.total) { VC.app.setTime(M.total); this.pause(); return; }
      VC.app.setTime(t, true);
      if (reapply) this.apply(t, true);
    }
  }
  VC.Player = Player;
})();
