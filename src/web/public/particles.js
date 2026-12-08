// Lightweight Ambient Particle Canvas for Biomes & Seasonal Events.
// Completely disabled in Default (Standard) view, when animations are OFF, or when tab is hidden.

export class AmbientParticleEngine {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    this.rafId = null;
    this.mode = 'none';
    this.accent = '#38bdf8';
    this.particles = [];
    this.enabled = false;

    this._onResize = () => this._resize();
    this._onVisibility = () => {
      if (document.hidden) {
        this._stopLoop();
      } else if (this.enabled) {
        this._startLoop();
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this._onResize);
      document.addEventListener('visibilitychange', this._onVisibility);
    }
  }

  _resize() {
    if (!this.canvas) return;
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
  }

  configure({ enabled, mode, accent }) {
    const nextEnabled = Boolean(enabled && mode && mode !== 'none');
    const changed = nextEnabled !== this.enabled || mode !== this.mode || accent !== this.accent;
    this.enabled = nextEnabled;
    this.mode = mode || 'none';
    this.accent = accent || '#38bdf8';

    if (!this.enabled) {
      this._stopLoop();
      this._clear();
      return;
    }

    if (changed || this.particles.length === 0) {
      this._resize();
      this._initParticles();
    }
    if (!document.hidden && !this.rafId) {
      this._startLoop();
    }
  }

  _initParticles() {
    const w = this.canvas?.width || 1280;
    const h = this.canvas?.height || 720;
    const count = this.mode === 'waves' ? 28 : this.mode === 'matrix' ? 42 : 34;
    this.particles = [];
    for (let i = 0; i < count; i++) {
      this.particles.push(this._spawn(w, h, true));
    }
  }

  _spawn(w, h, randomY = false) {
    const mode = this.mode;
    if (mode === 'embers' || mode === 'fireflies') {
      return {
        x: Math.random() * w,
        y: randomY ? Math.random() * h : h + 10,
        vx: (Math.random() - 0.5) * (mode === 'fireflies' ? 0.5 : 0.3),
        vy: mode === 'embers' ? -(0.35 + Math.random() * 0.7) : (Math.random() - 0.5) * 0.45,
        size: 1.5 + Math.random() * 2.5,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.25 + Math.random() * 0.55,
      };
    }
    if (mode === 'matrix') {
      const glyphs = '01ｱｲｳｴ';
      return {
        x: Math.floor(Math.random() * Math.max(1, Math.floor(w / 18))) * 18,
        y: randomY ? Math.random() * h : -20,
        vy: 1.2 + Math.random() * 2.2,
        char: glyphs[Math.floor(Math.random() * glyphs.length)],
        alpha: 0.14 + Math.random() * 0.22,
      };
    }
    if (mode === 'waves') {
      return {
        x: Math.random() * w,
        y: h - 12 - Math.random() * 90,
        vx: 0.35 + Math.random() * 0.45,
        len: 20 + Math.random() * 45,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.12 + Math.random() * 0.18,
      };
    }
    // petals, snow, harvestLeaves
    return {
      x: Math.random() * w,
      y: randomY ? Math.random() * h : -12,
      vx: (Math.random() - 0.5) * 0.45,
      vy: 0.35 + Math.random() * 0.75,
      size: mode === 'snow' ? 1.5 + Math.random() * 2.4 : 3 + Math.random() * 3,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.22 + Math.random() * 0.45,
    };
  }

  _clear() {
    if (!this.ctx || !this.canvas) return;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  _startLoop() {
    if (this.rafId) return;
    const step = () => {
      if (!this.enabled || document.hidden) {
        this.rafId = null;
        return;
      }
      this._drawFrame();
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  _stopLoop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  _drawFrame() {
    if (!this.ctx || !this.canvas) return;
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    const mode = this.mode;
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      p.phase = (p.phase || 0) + 0.03;

      if (mode === 'embers') {
        p.x += p.vx + Math.sin(p.phase) * 0.2;
        p.y += p.vy;
        if (p.y < -12) this.particles[i] = this._spawn(w, h, false);
        ctx.fillStyle = Math.random() > 0.3 ? `rgba(255, 138, 0, ${p.alpha})` : `rgba(255, 84, 0, ${p.alpha})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      } else if (mode === 'fireflies') {
        p.x += p.vx + Math.cos(p.phase) * 0.25;
        p.y += p.vy + Math.sin(p.phase * 0.7) * 0.2;
        if (p.x < -10) p.x = w + 10;
        if (p.x > w + 10) p.x = -10;
        if (p.y < -10) p.y = h + 10;
        if (p.y > h + 10) p.y = -10;
        const glow = p.alpha * (0.5 + 0.5 * Math.sin(p.phase * 2));
        ctx.fillStyle = `rgba(255, 209, 102, ${glow})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      } else if (mode === 'matrix') {
        p.y += p.vy;
        if (p.y > h + 20) this.particles[i] = this._spawn(w, h, false);
        ctx.fillStyle = this.accent;
        ctx.globalAlpha = p.alpha;
        ctx.font = '14px monospace';
        ctx.fillText(p.char, p.x, p.y);
        ctx.globalAlpha = 1;
      } else if (mode === 'waves') {
        p.x += p.vx;
        if (p.x > w + 50) p.x = -p.len;
        ctx.strokeStyle = this.accent;
        ctx.globalAlpha = p.alpha;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let dx = 0; dx <= p.len; dx += 6) {
          const wy = p.y + Math.sin((dx + p.x) * 0.08 + p.phase) * 3;
          if (dx === 0) ctx.moveTo(p.x + dx, wy);
          else ctx.lineTo(p.x + dx, wy);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
      } else {
        // petals, snow, harvestLeaves
        p.x += p.vx + Math.sin(p.phase) * 0.35;
        p.y += p.vy;
        if (p.y > h + 16) this.particles[i] = this._spawn(w, h, false);
        if (mode === 'snow') {
          ctx.fillStyle = `rgba(202, 240, 248, ${p.alpha})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
          ctx.fill();
        } else if (mode === 'harvestLeaves') {
          ctx.fillStyle = `rgba(244, 162, 97, ${p.alpha})`;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.phase);
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
          ctx.restore();
        } else {
          ctx.fillStyle = `rgba(255, 202, 212, ${p.alpha})`;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.phase * 0.7);
          ctx.beginPath();
          ctx.ellipse(0, 0, p.size, p.size * 0.55, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    }
  }
}
