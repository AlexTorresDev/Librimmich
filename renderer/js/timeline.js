import { h, monthName } from './util.js';

/**
 * Right-edge timeline scrubber. Years are labelled, every month with photos gets a tick;
 * hover to preview, click or drag to jump. `jump(key)` must resolve once the month is on screen.
 */
export function createTimeline({ scroller, groups, jump }) {
  const el = h('div', { class: 'timeline' });
  const bubble = h('div', { class: 'tl-bubble' });
  let ticks = new Map();
  let activeKey = null;
  let dragging = false;
  let jumpT = null;

  function build(months) {
    ticks = new Map();
    el.replaceChildren(bubble);
    const byYear = new Map();
    for (const m of months) {
      const y = m.key.slice(0, 4);
      if (!byYear.has(y)) byYear.set(y, []);
      byYear.get(y).push(m);
    }
    for (const [year, list] of byYear) {
      const total = list.reduce((a, m) => a + m.count, 0);
      const col = h('div', { class: 'tl-months' });
      for (const m of list) {
        const t = h('div', { class: 'tl-tick', 'data-key': m.key });
        ticks.set(m.key, t);
        col.append(t);
      }
      el.append(h('div', { class: 'tl-year', style: { flexGrow: String(Math.max(1, Math.sqrt(total))), flexBasis: `${Math.max(22, list.length * 5)}px` } },
        h('span', { class: 'tl-label' }, year), col));
    }
    markActive(true);
  }

  const labelFor = (key) => `${monthName(new Date(Date.UTC(+key.slice(0, 4), +key.slice(5), 1))).slice(0, 3)} ${key.slice(0, 4)}`;

  function keyAt(ev) {
    const t = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('[data-key]');
    if (t) return t.dataset.key;
    // pointer is over a label or gap: pick the nearest tick vertically
    let best = null, bd = 1e9;
    for (const [k, t2] of ticks) {
      const r = t2.getBoundingClientRect();
      const d = Math.abs(r.top + r.height / 2 - ev.clientY);
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  }

  function showBubble(ev, key) {
    if (!key) { bubble.classList.remove('on'); return; }
    const top = ev.clientY - el.getBoundingClientRect().top;
    bubble.style.top = `${top}px`;
    bubble.textContent = labelFor(key);
    bubble.classList.add('on');
  }

  el.addEventListener('pointermove', (ev) => {
    const key = keyAt(ev);
    showBubble(ev, key);
    if (dragging && key) { clearTimeout(jumpT); jumpT = setTimeout(() => jump(key), 90); }
  });
  el.addEventListener('pointerleave', () => { if (!dragging) bubble.classList.remove('on'); });
  el.addEventListener('pointerdown', (ev) => {
    dragging = true;
    el.setPointerCapture(ev.pointerId);
    const key = keyAt(ev);
    showBubble(ev, key);
    if (key) jump(key);
  });
  const end = () => { dragging = false; bubble.classList.remove('on'); };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);

  function markActive(force) {
    let cur = null;
    const top = scroller.getBoundingClientRect().top + 90;
    for (const [k, g] of groups) {
      if (g.section.getBoundingClientRect().top <= top) cur = k; else break;
    }
    if (!cur) cur = groups.keys().next().value ?? null;
    if (cur) cur = cur.slice(0, 7);
    if (cur === activeKey && !force) return;
    ticks.get(activeKey)?.classList.remove('active');
    activeKey = cur;
    ticks.get(cur)?.classList.add('active');
  }

  let raf = 0;
  const onScroll = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; markActive(); }); };
  scroller.addEventListener('scroll', onScroll, { passive: true });

  return {
    el, build, markActive,
    destroy: () => { scroller.removeEventListener('scroll', onScroll); el.remove(); },
  };
}
