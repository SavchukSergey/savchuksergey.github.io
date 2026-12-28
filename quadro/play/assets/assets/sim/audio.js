// Procedural motor + wind sound with Web Audio.
(function () {
  'use strict';

  class SimAudio {
    constructor() { this.ctx = null; this.enabled = true; this.started = false; }

    _ctor() {
      // In the Flutter web build we are a same-origin iframe; the parent document holds the user gesture.
      try { if (window.parent && window.parent !== window && window.parent.AudioContext) return window.parent.AudioContext; } catch (e) { }
      return window.AudioContext || window.webkitAudioContext;
    }

    start() {
      if (this.started || !this.enabled || this.disposed) return; // (disposed: for good, #483)
      const AC = this._ctor();
      if (!AC) return;
      try { this.ctx = new AC(); } catch (e) { return; }
      const ctx = this.ctx;
      this.master = ctx.createGain(); this.master.gain.value = 0; this.master.connect(ctx.destination);
      this.filter = ctx.createBiquadFilter(); this.filter.type = 'lowpass'; this.filter.frequency.value = 1500; this.filter.Q.value = 0.7;
      this.filter.connect(this.master);
      this.osc = [];
      for (let i = 0; i < 4; i++) {
        const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 100;
        const g = ctx.createGain(); g.gain.value = 0.18;
        o.connect(g); g.connect(this.filter); o.start();
        this.osc.push(o);
      }
      // harmonic buzz
      this.buzz = ctx.createOscillator(); this.buzz.type = 'square';
      this.buzzGain = ctx.createGain(); this.buzzGain.gain.value = 0.03;
      this.buzz.connect(this.buzzGain); this.buzzGain.connect(this.filter); this.buzz.start();
      // wind noise
      const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i++) { last = last * 0.97 + (Math.random() * 2 - 1) * 0.03; d[i] = last * 6; }
      this.noise = ctx.createBufferSource(); this.noise.buffer = buf; this.noise.loop = true;
      this.windFilter = ctx.createBiquadFilter(); this.windFilter.type = 'bandpass'; this.windFilter.frequency.value = 500; this.windFilter.Q.value = 0.5;
      this.windGain = ctx.createGain(); this.windGain.gain.value = 0;
      this.noise.connect(this.windFilter); this.windFilter.connect(this.windGain); this.windGain.connect(ctx.destination);
      this.noise.start();
      this.started = true;
    }

    setEnabled(on) {
      if (this.disposed) return;
      this.enabled = on;
      // (on while silenced - paused, hidden, a replay waiting: left to wake(), else the context ran
      // on, silent, until the loop came back, #483; a refused resume is no error)
      if (this.ctx) { if (!on) this.ctx.suspend().catch(() => { }); else if (!this.quiet) this.ctx.resume().catch(() => { }); }
    }

    update(drone, listenerDist, airspeed, isFpv) {
      if (!this.enabled) return;
      if (!this.started) this.start();
      if (!this.ctx) return;
      this.wake();
      const t = this.ctx.currentTime;
      const big = drone.p.gimbal;
      const base = big ? 55 : 80, span = big ? 260 : 520;
      let sum = 0;
      for (let i = 0; i < 4; i++) {
        const r = drone.motor[i];
        sum += r;
        this.osc[i].frequency.setTargetAtTime(base + r * span * (1 + i * 0.013), t, 0.02);
      }
      const avg = sum / 4;
      this.buzz.frequency.setTargetAtTime((base + avg * span) * 2, t, 0.02);
      this.filter.frequency.setTargetAtTime(500 + avg * 3500, t, 0.05);
      const att = isFpv ? 1 : 1 / (1 + listenerDist / 8);
      // a crash cuts the sound at once (the motors stop, and the FPV feed with them)
      const live = !drone.crashed && (drone.armed || avg > 0.02);
      this.master.gain.setTargetAtTime(live ? Math.min(0.5, avg * 0.55) * att : 0, t, drone.crashed ? 0.02 : 0.05);
      // wind rush in the FPV view: only while flying (it rose as a crashed drone fell, and went on
      // after the crash in a breeze, sounding like the motors still running)
      const w = isFpv && !drone.crashed && !drone.onGround ? Math.min(1, airspeed / 30) : 0;
      this.windGain.gain.setTargetAtTime(w * w * 0.25, t, 0.1);
      this.windFilter.frequency.setTargetAtTime(300 + airspeed * 25, t, 0.1);
    }

    /** Stops all nodes and closes the context. The context may live in the parent page (see _ctor),
     *  so it must be closed explicitly: unloading this iframe does not stop it. */
    dispose() {
      this.enabled = false;
      this.disposed = true;
      const ctx = this.ctx;
      this.ctx = null; this.started = false;
      if (!ctx) return;
      try { for (const n of [...(this.osc || []), this.buzz, this.noise]) n && n.stop(); } catch (e) { }
      try { this.master.disconnect(); this.windGain.disconnect(); } catch (e) { }
      if (ctx.state !== 'closed') ctx.close().catch(() => { });
    }

    /** Fades out, then suspends the audio context (paused, hidden, a replay stopped): silent
     *  oscillators would keep the audio thread busy, draining the battery. */
    silence() {
      if (!this.ctx || !this.master) return;
      if (this.quiet) return; // (already fading or asleep: called every frame while a replay waits)
      this.quiet = true;
      const t = this.ctx.currentTime;
      this.master.gain.setTargetAtTime(0, t, 0.05);
      this.windGain.gain.setTargetAtTime(0, t, 0.05);
      clearTimeout(this.sleepTimer);
      this.sleepTimer = setTimeout(() => {
        if (this.quiet && this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => { });
      }, 300);
    }

    /** Back from [silence]: the context runs again. */
    wake() {
      this.quiet = false;
      clearTimeout(this.sleepTimer);
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => { });
    }
  }

  window.QAudio = { SimAudio };
})();
