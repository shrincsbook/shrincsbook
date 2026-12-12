// Site-wide chaos banner: when a SHRINCSnet block sets off an event, every page shows it with a countdown,
// with a countdown and a link to the event's thread.
(() => {
  const css = `
.chaosbar{position:sticky;top:0;z-index:60;display:none;align-items:center;justify-content:center;flex-wrap:wrap;gap:4px 14px;padding:8px 16px;font:700 13px/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#fff;background:#0c0705;border-bottom:2px solid #ff3b2f;text-align:center}
.chaosbar.on{display:flex}
.chaosbar .ct{letter-spacing:.12em}.chaosbar .cb{font-weight:400;opacity:.9}.chaosbar .cl{font-variant-numeric:tabular-nums;color:#ffd23f}
.chaosbar a{color:#ffd23f;text-decoration:none;font-weight:700}.chaosbar a:hover{text-decoration:underline}
.chaosbar .cw{font-weight:400;opacity:.7;font-size:12px}
.chaosbar[data-k=blackout]{border-color:#5fe8d8}.chaosbar[data-k=blackout] .ct{color:#5fe8d8}
.chaosbar[data-k=glitch]{border-color:#c06bff}.chaosbar[data-k=glitch] .ct{color:#c06bff}
.chaosbar[data-k=purge]{border-color:#ff3b2f}.chaosbar[data-k=purge] .ct{color:#ff6b5f}
.chaosbar[data-k=inversion]{border-color:#f3bf17}.chaosbar[data-k=inversion] .ct{color:#f3bf17;display:inline-block;transform:scaleX(-1)}
header.bar,.bar{top:var(--chaos-h,0px)}
@media (max-width:640px){.chaosbar .cb,.chaosbar .cw{display:none}.chaosbar{padding:6px 10px;font-size:12px}}
`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  const bar = document.createElement('div'); bar.className = 'chaosbar'; bar.setAttribute('role', 'status'); bar.setAttribute('aria-live', 'polite');
  const mount = () => { document.body.prepend(bar); };
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const left = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  let ev = null, last = null;
  const forum = location.pathname.startsWith('/forum');
  function paint() {
    const root = document.documentElement;
    if (!ev || Date.now() >= ev.ends) {
      bar.classList.remove('on');
      root.style.setProperty('--chaos-h', '0px');
      return;
    }
    bar.dataset.k = ev.key;
    const thread = ev.post_id ? `<a href="${forum ? '' : '/forum'}#no-${+ev.post_id}">watch it →</a>` : `<a href="/forum">watch it →</a>`;
    const blk = ev.height ? `<span class="cw">set off by <a href="https://mempool.shrincsnet.com/block/${esc(ev.hash || '')}" target="_blank" rel="noopener">block ${+ev.height}</a></span>` : '';
    bar.innerHTML = `<span class="ct">⚠ ${esc(ev.title)}</span><span class="cb">${esc(ev.blurb)}</span><span class="cl" data-cl>${left(ev.ends - Date.now())}</span>${blk}${thread}`;
    bar.classList.add('on');
    requestAnimationFrame(() => root.style.setProperty('--chaos-h', bar.offsetHeight + 'px'));
  }
  setInterval(() => {
    if (!ev) return;
    if (Date.now() >= ev.ends) { paint(); ev = null; window.dispatchEvent(new CustomEvent('sb-chaos', { detail: null })); return; }
    const cl = bar.querySelector('[data-cl]'); if (cl) cl.textContent = left(ev.ends - Date.now());
  }, 1000);
  async function poll() {
    try {
      const d = await (await fetch('/api/chaos', { cache: 'no-store' })).json();
      const e = d.event && d.event.active ? d.event : null;
      const sig = e ? `${e.key}:${e.started}:${e.post_id}` : '';
      if (sig !== last) { last = sig; ev = e; paint(); window.dispatchEvent(new CustomEvent('sb-chaos', { detail: ev })); }
    } catch (_) {}
  }
  poll(); setInterval(poll, 20000);
  addEventListener('resize', () => { if (bar.classList.contains('on')) document.documentElement.style.setProperty('--chaos-h', bar.offsetHeight + 'px'); });
  window.SBCHAOS = { refresh: poll };
})();
