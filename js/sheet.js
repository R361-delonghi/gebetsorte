// Bottom Sheet mit drei Stufen (eingeklappt / halb / voll) für das Handy.
// Auf dem Desktop ist dasselbe Element ein festes Seitenpanel.

export class Sheet {
  constructor(el, { desktopQuery, topOffset, onChange }) {
    this.el = el;
    this.mq = desktopQuery;
    this.topOffset = topOffset; // Funktion: Abstand oben im Vollbild (unter der Suchleiste)
    this.onChange = onChange;
    this.snap = 'collapsed';
    this.y = 0;
    this._bind();
    window.addEventListener('resize', () => this.setSnap(this.snap, false));
    this.mq.addEventListener('change', () => this.setSnap(this.snap, false));
  }

  get isDesktop() { return this.mq.matches; }

  heights() {
    const H = window.innerHeight;
    const head = this.el.querySelector('.sheet-head');
    const handle = this.el.querySelector('.sheet-handle');
    const safeB = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-b')) || 0;
    const collapsed = Math.round((handle?.offsetHeight || 0) + (head?.offsetHeight || 64) + safeB + 6);
    const full = Math.round(H - this.topOffset());
    const half = Math.round(Math.min(Math.max(H * 0.5, collapsed + 160), full - 40));
    return { H, collapsed, half, full };
  }

  visibleHeight() {
    if (this.isDesktop) return 0;
    return this.heights()[this.snap];
  }

  setSnap(name, animate = true) {
    this.snap = name;
    const el = this.el;
    if (this.isDesktop) {
      el.style.transform = '';
      el.style.height = '';
      el.dataset.snap = 'panel';
      document.documentElement.style.setProperty('--sheet-visible', '0px');
      this.onChange?.(name);
      return;
    }
    const h = this.heights();
    el.style.height = `${h.full}px`;
    this.y = h.full - h[name];
    el.classList.toggle('no-anim', !animate);
    el.style.transform = `translate3d(0, ${this.y}px, 0)`;
    el.dataset.snap = name;
    document.documentElement.style.setProperty('--sheet-visible', `${h[name]}px`);
    // Scrollbereich endet am sichtbaren Rand des Sheets
    el.style.setProperty('--sheet-scroll-h', `${h[name] - (el.querySelector('.sheet-handle')?.offsetHeight || 0) - (el.querySelector('.sheet-head')?.offsetHeight || 0)}px`);
    if (!animate) requestAnimationFrame(() => el.classList.remove('no-anim'));
    this.onChange?.(name);
  }

  // Inhalt hat sich geändert (Kopfhöhe) – Position neu berechnen
  refresh() { this.setSnap(this.snap, false); }

  _bind() {
    const el = this.el;
    let start = null;
    el.addEventListener('pointerdown', (e) => {
      if (this.isDesktop || e.button > 0) return;
      const inScroll = e.target.closest('.sheet-scroll');
      const interactive = e.target.closest('button, a, input, select, summary, label, [role="button"]');
      if (inScroll && this.snap === 'full') return; // im Vollbild scrollt der Inhalt
      if (interactive && !e.target.closest('.sheet-handle')) {
        // Tippen auf Bedienelemente nicht abfangen – Ziehen wird erst nach Bewegung erkannt
        start = { y: e.clientY, t: performance.now(), y0: this.y, id: e.pointerId, pending: true };
        return;
      }
      start = { y: e.clientY, t: performance.now(), y0: this.y, id: e.pointerId, pending: false };
      try { el.setPointerCapture(e.pointerId); } catch { /* synthetisch oder schon beendet */ }
      el.classList.add('dragging');
    });
    el.addEventListener('pointermove', (e) => {
      if (!start || e.pointerId !== start.id) return;
      const dy = e.clientY - start.y;
      if (start.pending) {
        if (Math.abs(dy) < 8) return;
        start.pending = false;
        try { el.setPointerCapture(e.pointerId); } catch { /* synthetisch oder schon beendet */ }
        el.classList.add('dragging');
      }
      const h = this.heights();
      const min = 0;
      const max = h.full - h.collapsed;
      let y = start.y0 + dy;
      if (y < min) y = min - (min - y) / 4; // Widerstand
      if (y > max) y = max + (y - max) / 4;
      this.y = y;
      el.style.transform = `translate3d(0, ${y}px, 0)`;
      document.documentElement.style.setProperty('--sheet-visible', `${h.full - y}px`);
      start.last = { y: e.clientY, t: performance.now() };
    });
    const end = (e) => {
      if (!start || e.pointerId !== start.id) return;
      const s = start;
      start = null;
      el.classList.remove('dragging');
      if (s.pending) return; // war ein Tippen
      const dy = e.clientY - s.y;
      if (Math.abs(dy) < 6 && e.target.closest('.sheet-handle, .sheet-head')) {
        // Tippen auf Griff/Kopf: eine Stufe weiter
        this.setSnap(this.snap === 'collapsed' ? 'half' : this.snap === 'half' ? 'full' : 'half');
        return;
      }
      const dt = Math.max(1, performance.now() - (s.last?.t ?? s.t));
      const v = s.last ? (e.clientY - s.last.y) / dt : 0; // px/ms
      const h = this.heights();
      const visible = h.full - this.y - v * 220; // Schwung einrechnen
      const order = ['collapsed', 'half', 'full'];
      let best = order[0];
      for (const n of order) if (Math.abs(h[n] - visible) < Math.abs(h[best] - visible)) best = n;
      this.setSnap(best);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }
}
