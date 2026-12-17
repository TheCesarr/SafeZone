// SafeZone site: download link, scroll reveal, card spotlight, preview tilt, particle field.
(() => {
  'use strict';

  const REPO = 'TheCesarr/SafeZone';
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia('(pointer: fine)').matches;

  // ── Download: point every button at the newest Windows installer ──────────
  // Falls back to the releases page (already in the HTML) if GitHub can't be reached.
  const setText = (sel, text) => document.querySelectorAll(sel).forEach((el) => { el.textContent = text; });
  fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`GitHub ${r.status}`))))
    .then((rel) => {
      const asset = (rel.assets || []).find((a) => /^SafeZone-Setup-[\d.]+\.exe$/i.test(a.name));
      if (!asset) return;
      document.querySelectorAll('[data-download]').forEach((a) => {
        a.href = asset.browser_download_url;
        a.setAttribute('download', '');
      });
      const version = (rel.tag_name || '').replace(/^v/i, '');
      if (version) setText('[data-version]', `Sürüm ${version}`);
      setText('[data-size]', `${Math.round(asset.size / 1048576)} MB`);
      const date = new Date(rel.published_at || asset.updated_at);
      if (!Number.isNaN(date.getTime())) {
        setText('[data-date]', date.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' }));
      }
    })
    .catch(() => { /* keep the releases-page link */ });

  document.getElementById('year').textContent = String(new Date().getFullYear());

  // ── Nav background once the page scrolls ───────────────────────────────────
  const nav = document.getElementById('nav');
  const onScroll = () => nav.classList.toggle('is-scrolled', window.scrollY > 12);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  // ── Reveal on scroll (staggered within a group) ────────────────────────────
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      e.target.classList.add('is-in');
      io.unobserve(e.target);
    });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
  document.querySelectorAll('.reveal').forEach((el) => {
    const siblings = [...el.parentElement.children].filter((c) => c.classList.contains('reveal'));
    el.style.setProperty('--d', `${Math.min(siblings.indexOf(el), 6) * 0.08}s`);
    io.observe(el);
  });

  // ── Spotlight that follows the pointer on cards ────────────────────────────
  if (finePointer) {
    document.addEventListener('pointermove', (e) => {
      const card = e.target.closest && e.target.closest('.card');
      if (!card) return;
      const r = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - r.left}px`);
      card.style.setProperty('--my', `${e.clientY - r.top}px`);
    }, { passive: true });
  }

  // ── App preview: flattens as it scrolls into view, tilts toward the pointer ─
  const stage = document.getElementById('stage');
  const app = stage && stage.querySelector('.app');
  if (app && !reduceMotion) {
    let tiltX = 8, tiltY = 0, raf = 0;
    const apply = () => { raf = 0; app.style.setProperty('--rx', `${tiltX.toFixed(2)}deg`); app.style.setProperty('--ry', `${tiltY.toFixed(2)}deg`); };
    const queue = () => { if (!raf) raf = requestAnimationFrame(apply); };
    const fromScroll = () => {
      const r = stage.getBoundingClientRect();
      const t = Math.min(1, Math.max(0, (window.innerHeight - r.top) / (window.innerHeight * 0.9)));
      tiltX = 12 * (1 - t) + 1.5;
      queue();
    };
    window.addEventListener('scroll', fromScroll, { passive: true });
    fromScroll();
    if (finePointer) {
      stage.addEventListener('pointermove', (e) => {
        const r = stage.getBoundingClientRect();
        tiltY = ((e.clientX - r.left) / r.width - 0.5) * 6;
        queue();
      });
      stage.addEventListener('pointerleave', () => { tiltY = 0; queue(); });
    }
  }

  // ── Particle field: drifting points that link up near each other and the pointer ─
  const canvas = document.getElementById('stars');
  const ctx = canvas && canvas.getContext('2d');
  if (!ctx) return;
  let w = 0, h = 0, dpr = 1, points = [], running = true;
  const pointer = { x: -9999, y: -9999 };
  const LINK = 130;

  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = canvas.clientWidth; h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const count = Math.round(Math.min(110, (w * h) / 14000));
    points = Array.from({ length: count }, () => ({
      x: Math.random() * w, y: Math.random() * h,
      vx: (Math.random() - 0.5) * 0.22, vy: (Math.random() - 0.5) * 0.22,
      r: Math.random() * 1.3 + 0.4, hue: Math.random() < 0.75 ? 255 : 190,
    }));
  };

  const draw = () => {
    ctx.clearRect(0, 0, w, h);
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      if (!reduceMotion) {
        p.x += p.vx; p.y += p.vy;
        if (p.x < -10) p.x = w + 10; else if (p.x > w + 10) p.x = -10;
        if (p.y < -10) p.y = h + 10; else if (p.y > h + 10) p.y = -10;
        // gentle pull toward the pointer
        const dx = pointer.x - p.x, dy = pointer.y - p.y, d2 = dx * dx + dy * dy;
        if (d2 < 40000) { p.x += dx * 0.0016; p.y += dy * 0.0016; }
      }
      for (let j = i + 1; j < points.length; j++) {
        const q = points[j];
        const dx = p.x - q.x, dy = p.y - q.y, d = Math.hypot(dx, dy);
        if (d < LINK) {
          ctx.strokeStyle = `rgba(150, 130, 255, ${(1 - d / LINK) * 0.16})`;
          ctx.lineWidth = 0.6;
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
        }
      }
      const pd = Math.hypot(pointer.x - p.x, pointer.y - p.y);
      if (pd < 180) {
        ctx.strokeStyle = `rgba(69, 227, 255, ${(1 - pd / 180) * 0.28})`;
        ctx.lineWidth = 0.7;
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(pointer.x, pointer.y); ctx.stroke();
      }
      ctx.fillStyle = `hsla(${p.hue}, 100%, 80%, ${0.35 + p.r * 0.3})`;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
    }
  };

  const loop = () => {
    if (!running) return;
    draw();
    requestAnimationFrame(loop);
  };

  resize();
  window.addEventListener('resize', () => { resize(); if (reduceMotion) draw(); });
  if (finePointer) {
    window.addEventListener('pointermove', (e) => { pointer.x = e.clientX; pointer.y = e.clientY; }, { passive: true });
    document.addEventListener('pointerleave', () => { pointer.x = pointer.y = -9999; });
  }
  if (reduceMotion) {
    draw(); // one still frame
  } else {
    document.addEventListener('visibilitychange', () => {
      running = !document.hidden;
      if (running) requestAnimationFrame(loop);
    });
    requestAnimationFrame(loop);
  }
})();
