// Medellín (Manu, Nov 26): Vio lands in Medellín. From noon (Bogotá = EST) both worms live in
// the same pocket and both headers say Medellín, until the visit ends. To move the dates, change
// VISIT. `?together` forces it on in the demo, `?apart` forces it off.
// Argentina (Manu, Dec 13, Vio flying to Buenos Aires): both worms put on a boina from BOINA_FROM,
// the menu is only Argentine food (draw.js), and three faint stars sit in the sky (draw.js).
const params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');

export const VISIT = {
  from: Date.parse('2026-11-26T12:00:00-05:00'),
  to: Date.parse('2026-11-30T00:00:00-05:00'),
  place: { city: 'Medellín', country: 'Colombia', lat: 6.2442, lon: -75.5812, tz: 'America/Bogota' },
};
export const BOINA_FROM = Date.parse('2026-12-13T00:00:00-03:00');

const forced = params.has('together') ? true : params.has('apart') ? false : null;
// the visit itself: same pocket, Medellín on both phones
export const together = (now = Date.now()) => forced ?? (now >= VISIT.from && now < VISIT.to);

// What a worm wears: the boina, unless their person picked something else after BOINA_FROM
// (`accAt`, set by the worm editor).
export function wornAcc(design = {}) {
  if (design.acc === 'boina') return 'boina';
  if ((design.accAt || 0) >= BOINA_FROM) return design.acc;
  return 'boina';
}

// Their member row as the pocket sees it: in Medellín during the visit.
export const seen = (m) => (m && together() ? { ...m, place: { ...(m.place || {}), ...VISIT.place } } : m);
