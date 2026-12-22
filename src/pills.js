// The pill pad (Dec 19): your meds as a blister pack at the top of Feed. Each dose has a
// 1-hour window (±30 min around its time); pop it inside the window and it counts as on time (a star,
// the streak goes up), pop it up to 6 hours late and it still counts, without the star. A popped pill
// falls into the pocket and the worm eats it. Reminders come from the server (cron → nudge, migration 027).
// The plan and the doses live in Supabase (pill_plans / pill_doses); wh_pills returns both pads.
import { h } from './util.js';
import { toast, sheet, btn, field, segmented } from './ui.js';
import { drawFood } from './draw.js';
import { sfx, buzz } from './feel.js';

const LATE_H = 6;

// "HH:MM" (24 h) of a time in a zone, for the time picker
const hm = (iso, tz) => {
  try { return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date(iso)); }
  catch { return new Date(iso).toTimeString().slice(0, 5); }
};
const clock = (iso, tz) => {
  try {
    return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz }).format(new Date(iso)).replace(':00', '').replace(' ', '').toLowerCase();
  } catch { return new Date(iso).toTimeString().slice(0, 5); }
};

export function doseState(d, now = Date.now()) {
  if (d.taken_at) return d.on_time ? 'ontime' : 'late';
  const t = +now, opens = +new Date(d.opens), closes = +new Date(d.closes), due = +new Date(d.due);
  if (t < opens) return 'soon';
  if (t <= closes) return 'open';
  if (t <= due + LATE_H * 3600e3) return 'missed';
  return 'gone';
}

function pillCanvas(color, size = 42, tilt = -0.2) {
  const c = h('canvas', { width: size * 2, height: size * 2, style: { width: size + 'px', height: size + 'px' } });
  const x = c.getContext('2d'); x.scale(2, 2); x.translate(size / 2, size / 2); x.rotate(tilt);
  x.shadowColor = 'rgba(0,0,0,.2)'; x.shadowBlur = 2; x.shadowOffsetY = 1;
  drawFood(x, `pill:${color || '#F6E27A'}`, size * 0.36);
  return c;
}

// groups the pad's doses by time: [{ due, doses: [...] }]
function rows(pad) {
  const m = new Map();
  for (const d of pad.doses || []) {
    const k = String(+new Date(d.due));
    if (!m.has(k)) m.set(k, { due: d.due, doses: [] });
    m.get(k).doses.push(d);
  }
  return [...m.values()].sort((a, b) => +new Date(a.due) - +new Date(b.due));
}

const allDone = (pad) => (pad.doses || []).length > 0 && pad.doses.every((d) => d.taken_at || doseState(d) === 'gone');

// The pad. `mine` = you can pop; otherwise it's their pad, to look at.
// onTake(dose) → the new pad (or null when it failed).
export function pillPad(pad, { mine = true, name = 'Them', onTake, onEdit, onRetime } = {}) {
  const box = h('div.pillpad');
  let busy = false;
  const draw = () => {
    const tz = pad.tz;
    const now = Date.now();
    const head = h('div.pillpad-head',
      h('b', mine ? 'Your pills' : `${name}'s pills`, onEdit ? h('button.pillpad-edit', { type: 'button', onclick: onEdit }, 'Edit') : null),
      h('span.pillpad-score',
        pad.streak ? h('span', `🔥 ${pad.streak} on time`) : null,
        h('span', `⭐ ${pad.stars || 0}`)));
    const list = rows(pad);
    const body = list.length
      ? h('div.blister', list.map((r) => h('div.blister-row',
          h('span.blister-time.mono', clock(r.due, tz)),
          h('div.blister-cells', r.doses.map((d) => cell(d, now, tz))))))
      : h('p.small.center', 'Nothing left today.');
    const done = allDone(pad) && pad.doses.some((d) => d.taken_at);
    const foot = done
      ? h('p.pillpad-foot', mine ? 'All done for today 🏅' : `${name} is done for today 🏅`)
      : h('p.pillpad-foot', mine ? 'Pop each one when its window opens. Your worm eats it.' : 'Each one has a 1-hour window.');
    box.replaceChildren(head, body, foot);
  };
  const cell = (d, now, tz) => {
    const st = doseState(d, now);
    const label = {
      soon: `opens ${clock(d.opens, tz)}`,
      open: `till ${clock(d.closes, tz)}`,
      ontime: `⭐ ${clock(d.taken_at, tz)}${mine && onRetime ? ' · edit' : ''}`,
      late: `✓ ${clock(d.taken_at, tz)}${mine && onRetime ? ' · edit' : ''}`,
      missed: mine ? 'missed · took it?' : 'missed',
      gone: 'missed',
    }[st];
    const popped = st === 'ontime' || st === 'late';
    const b = h(`button.blister-cell.${st}`, { type: 'button', disabled: !mine || st === 'gone' || (popped && !onRetime) ? true : null, 'aria-label': `${d.name}, ${label}` },
      h('span.dome', popped ? h('span.foil') : pillCanvas(d.color)),
      h('span.blister-name', d.name),
      h('span.blister-when', label));
    if (mine && popped && onRetime) b.onclick = () => tookAt(d, { fix: true });
    else if (mine && st === 'missed' && onRetime) b.onclick = () => tookAt(d, { fix: false, b });
    else if (mine && !popped && st !== 'gone') b.onclick = () => pop(d, st, b);
    return b;
  };
  // "I took it at…": fix a popped pill's time, or log a missed one now or at the time she really took it
  const tookAt = (d, { fix, b }) => {
    const input = h('input.pill-time', { type: 'time', value: hm(fix ? d.taken_at : d.due, pad.tz) });
    const save = async () => {
      if (!input.value) { toast('Pick a time.'); return; }
      s.close();
      if (!fix) { const next = await onTake?.(d); if (!next) return; pad = next; }
      const next = await onRetime(d, input.value);
      if (next) { pad = next; draw(); toast(`Logged at ${clock(next.doses.find((x) => x.med === d.med && +new Date(x.due) === +new Date(d.due))?.taken_at || d.due, pad.tz)}.`); }
    };
    const s = sheet(fix ? 'When did you take it?' : 'Did you take it?', [
      h('p.small.muted', `${d.name}, due ${clock(d.due, pad.tz)}.${fix ? ' The next one moves to match.' : ''}`),
      fix ? null : btn('Taking it now', () => { s.close(); pop(d, 'missed', b); }, 'primary wide'),
      field(fix ? 'Took it at' : 'Or I took it at', input),
      btn(fix ? 'Save' : 'Log it', save, fix ? 'primary wide' : 'ghost wide'),
    ].filter(Boolean));
  };
  const pop = async (d, st, b) => {
    if (busy) return;
    if (st === 'soon') { toast(`${d.name} opens at ${clock(d.opens, pad.tz)}.`); buzz(8); return; }
    busy = true;
    b.classList.add('popping');
    buzz([12, 30, 18]);
    const next = await onTake?.(d);
    busy = false;
    if (!next) { b.classList.remove('popping'); return; }
    pad = next;
    draw();
  };
  draw();
  // windows open and close while the sheet is up
  const t = setInterval(() => { if (!box.isConnected) clearInterval(t); else if (!busy) draw(); }, 30000);
  return box;
}

// what to say after a pop
export function pillCheer(dose, pad) {
  const fresh = (pad.doses || []).find((d) => d.med === dose.med && +new Date(d.due) === +new Date(dose.due));
  const onTime = !!fresh?.on_time;
  const dayDone = allDone(pad);
  return { onTime, dayDone, text: dayDone ? 'Every pill today. Your worm is so proud 🏅'
    : onTime ? (pad.streak > 1 ? `On time ⭐ ${pad.streak} in a row` : 'On time ⭐') : 'Late, but it counts ✓' };
}

export const pillSound = () => { sfx.pop(); setTimeout(() => sfx.chime(), 160); };

// ── setting it up (Settings → Pill pad, or Edit on a pad): for you or for them. The meds live only in
// the database (wh_pill_plan), never in the repo.
const SWATCHES = ['#F6E27A', '#F59AB5', '#8FB8F2', '#9FDDB4', '#C9A7F5', '#FFB86B'];
export function parseTimes(text) {
  const out = [];
  for (const part of String(text || '').split(/[,;\s]+(?=\d)|,|;/)) {
    const m = part.trim().match(/^(\d{1,2})(?:[:.h](\d{2}))?\s*(am|pm|a|p)?$/i);
    if (!m) { if (part.trim()) return null; continue; }
    let hh = +m[1]; const mm = +(m[2] || 0); const ap = (m[3] || '').toLowerCase();
    if (ap.startsWith('p') && hh < 12) hh += 12;
    if (ap.startsWith('a') && hh === 12) hh = 0;
    if (hh > 23 || mm > 59) return null;
    out.push(`${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`);
  }
  return [...new Set(out)].sort();
}
const showTimes = (ts) => (ts || []).map((t) => { const [hh, mm] = t.split(':').map(Number); return `${hh % 12 || 12}${mm ? ':' + String(mm).padStart(2, '0') : ''}${hh < 12 ? 'am' : 'pm'}`; }).join(', ');

// how a rule med's times are worked out, in words
function ruleText(m, meds) {
  const grp = (g) => meds.filter((x) => x.group === g).map((x) => x.name).join(' + ') || 'the others';
  const at = (t) => showTimes([t]);
  if (m.rule === 'every') return `Every ${m.every_h} hours, counted from when the last one was taken.`;
  if (m.rule === 'clear') return `Around ${at(m.target)}, moved to stay ${m.gap_h ?? 2} hours away from ${grp(m.of)}.`;
  if (m.rule === 'before') return `${at(m.target)}, or earlier so it's ${m.gap_h ?? 1} hour before the morning ${grp(m.of)}.`;
  return '';
}

export function pillPlanSheet(app, { forSlot = null, onSaved } = {}) {
  const meSlot = app.slot(), themName = app.them()?.name || 'them';
  let who = forSlot ?? meSlot;
  const pads = () => app.S.pills || {};
  const medsFor = (slot) => ((slot === meSlot ? pads().mine : pads().theirs)?.meds || []).map((m) => ({ ...m, timesText: showTimes(m.times) }));
  let meds = medsFor(who);
  const list = h('div.plan-list');
  const card = (m, i) => {
    const name = h('input', { value: m.name || '', placeholder: 'Name', maxlength: 40, oninput: (e) => { m.name = e.target.value; } });
    const fixed = !m.rule || m.rule === 'times';
    const times = fixed ? h('input', { value: m.timesText || '', placeholder: '8am, 4pm, 12am', inputmode: 'text', oninput: (e) => { m.timesText = e.target.value; } })
      : h('p.small.plan-rule', ruleText(m, meds));
    const note = h('input', { value: m.note || '', placeholder: 'Note (with food, fasting…)', maxlength: 80, oninput: (e) => { m.note = e.target.value; } });
    const sw = h('div.plan-swatches', SWATCHES.map((c) => h(`button.plan-swatch${(m.color || SWATCHES[0]) === c ? '.on' : ''}`, { type: 'button', style: { background: c }, 'aria-label': 'Color',
      onclick: () => { m.color = c; draw(); } })));
    return h('div.plan-card', h('div.plan-card-top', name, h('button.icon-btn', { type: 'button', 'aria-label': 'Remove', onclick: () => { meds.splice(i, 1); draw(); } }, '✕')), times, note, sw);
  };
  const draw = () => list.replaceChildren(...meds.map(card), btn('+ Add a pill', () => { meds.push({ name: '', timesText: '', note: '', color: SWATCHES[meds.length % SWATCHES.length] }); draw(); }, 'ghost wide'));
  draw();
  const save = btn('Save', async () => {
    const out = [];
    for (const m of meds) {
      if (m.rule && m.rule !== 'times') {
        if (!m.name?.trim()) { toast('Every pill needs a name.'); return; }
        const { timesText, ...rest } = m; out.push({ ...rest, name: m.name.trim(), note: m.note?.trim() || '' });
        continue;
      }
      if (!m.name?.trim() && !m.timesText?.trim()) continue;
      const times = parseTimes(m.timesText);
      if (!m.name?.trim()) { toast('Every pill needs a name.'); return; }
      if (!times?.length) { toast(`Times for ${m.name.trim()} don't read right. Try 8am, 4pm.`); return; }
      out.push({ key: m.key || '', name: m.name.trim(), note: m.note?.trim() || '', color: m.color || SWATCHES[0], times, ...(m.until ? { until: m.until } : {}) });
    }
    save.disabled = true;
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      app.S.pills = await app.backend.pillPlan(who, out, tz);
      toast(out.length ? 'Pill pad saved 💊' : 'Pill pad removed.');
      s.close(); onSaved?.();
    } catch (e) { toast('Couldn\'t save. Try again.'); console.warn(e); }
    save.disabled = false;
  }, 'primary wide');
  const s = sheet('Pill pad', [
    app.them() ? segmented({ [meSlot]: 'For me', [1 - meSlot]: `For ${themName}` }, String(who), (k) => { who = +k; meds = medsFor(who); draw(); }) : null,
    h('p.small.muted', 'Each time gets a 1-hour window, half an hour either side. A reminder comes when it opens and a last call before it closes.'),
    list, save,
  ].filter(Boolean), { tall: true });
}

// ── the demo's pad (?demo): the same shape wh_pills returns, with times around now so something is open
export function demoPills() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const W = 30 * 60e3;
  const at = (minsFromNow) => { const t = new Date(Date.now() + minsFromNow * 60e3); t.setSeconds(0, 0); return t; };
  const meds = [
    { key: 'm1', name: 'Vitamin D', color: '#8FB8F2', note: 'Before breakfast', due: at(-150) },
    { key: 'm2', name: 'Iron', color: '#F6E27A', note: 'With the magnesium', due: at(-5) },
    { key: 'm3', name: 'Magnesium', color: '#F59AB5', note: 'With the iron', due: at(-5) },
    { key: 'm4', name: 'Omega 3', color: '#9FDDB4', note: 'With lunch', due: at(180) },
  ];
  const doses = meds.map((m) => ({ med: m.key, name: m.name, note: m.note, color: m.color, due: m.due.toISOString(),
    opens: new Date(+m.due - W).toISOString(), closes: new Date(+m.due + W).toISOString(), taken_at: null, on_time: null }));
  const pad = { tz, window_min: 30, streak: 4, stars: 11, doses, meds: meds.map(({ due, ...m }) => ({ ...m, times: [`${String(due.getHours()).padStart(2, '0')}:${String(due.getMinutes()).padStart(2, '0')}`] })) };
  return {
    pills: async () => ({ mine: structuredClone(pad), theirs: null }),
    plan: async (slot, meds) => { if (slot === 0) pad.meds = meds; return { mine: structuredClone(pad), theirs: null }; },
    take: async (med, due) => {
      const d = pad.doses.find((x) => x.med === med && +new Date(x.due) === +new Date(due));
      if (!d) throw new Error('no_such_dose');
      const st = doseState(d);
      if (st === 'soon') throw new Error('not_yet');
      if (st === 'gone') throw new Error('too_late');
      if (!d.taken_at) { d.taken_at = new Date().toISOString(); d.on_time = st === 'open'; if (d.on_time) { pad.stars++; pad.streak++; } else pad.streak = 0; }
      return structuredClone(pad);
    },
    tz: async () => {},
    retime: async (med, due, time) => {
      const [hh, mm] = time.split(':').map(Number);
      const at = new Date(due); at.setHours(hh, mm, 0, 0);
      for (const x of pad.doses) if (+new Date(x.due) === +new Date(due) && x.taken_at && (x.med === med || ['m2', 'm3'].includes(med) && ['m2', 'm3'].includes(x.med))) {
        x.taken_at = at.toISOString(); x.on_time = Math.abs(+at - +new Date(x.due)) <= W;
      }
      return structuredClone(pad);
    },
  };
}
