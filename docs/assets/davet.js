// Invite page: …/davet/#ABC123 (or ?kod=ABC123). The code sits after "#", so it never
// reaches the web server. "SafeZone'da Aç" hands it to the app as safezone://davet/ABC123;
// the app only fills in its join dialog, the user still confirms there.
(() => {
  'use strict';
  const CODE_RE = /^[A-Z0-9]{4,16}$/;
  const fromHash = decodeURIComponent(location.hash.replace(/^#/, ''));
  const fromQuery = new URLSearchParams(location.search).get('kod') || '';
  const code = (fromHash || fromQuery).trim().toUpperCase();

  const card = document.getElementById('invite');
  const ok = card.querySelector('.invite-ok');
  const bad = card.querySelector('.invite-bad');

  if (!CODE_RE.test(code)) {
    ok.hidden = true;
    bad.hidden = false;
    return;
  }

  document.getElementById('code').textContent = code;
  document.title = `SafeZone daveti · ${code}`;

  const open = document.getElementById('open');
  const hint = document.getElementById('hint');
  open.href = `safezone://davet/${encodeURIComponent(code)}`;

  // If the browser hands the link to the app, the page loses focus. If it doesn't
  // within a moment, the app is probably not installed: show how to get it.
  open.addEventListener('click', () => {
    let left = false;
    const onBlur = () => { left = true; };
    window.addEventListener('blur', onBlur, { once: true });
    setTimeout(() => {
      window.removeEventListener('blur', onBlur);
      if (!left && !document.hidden) hint.hidden = false;
    }, 1600);
  });

  const copy = document.getElementById('copy');
  copy.addEventListener('click', () => {
    const done = () => { copy.textContent = 'Kopyalandı'; setTimeout(() => { copy.textContent = 'Kopyala'; }, 1800); };
    if (navigator.clipboard) navigator.clipboard.writeText(code).then(done).catch(() => {});
  });
})();
