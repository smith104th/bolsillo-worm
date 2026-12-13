// Visits: while one is on, both worms live in the same pocket and both headers say its city.
// Medellín (Nov 26 to 30), then Buenos Aires (Dec 13, Vio flying in to Manu; end date is a guess
// until Manu says). To move dates, change VISITS. `?together` forces the latest one on in the
// demo, `?apart` forces it off.
// Argentina (Manu, Dec 13, Vio flying to Buenos Aires): both worms put on a boina from BOINA_FROM,
// the menu is only Argentine food (draw.js), and three faint stars sit in the sky (draw.js).
const params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');

export const VISITS = [
  {
    key: 'medellin',
    from: Date.parse('2026-11-26T12:00:00-05:00'),
    to: Date.parse('2026-11-30T00:00:00-05:00'),
    place: { city: 'Medellín', country: 'Colombia', lat: 6.2442, lon: -75.5812, tz: 'America/Bogota' },
  },
  {
    key: 'buenosaires',
    from: Date.parse('2026-12-13T00:00:00-03:00'),
    to: Date.parse('2027-01-01T00:00:00-03:00'),
    place: { city: 'Buenos Aires', country: 'Argentina', lat: -34.6037, lon: -58.3816, tz: 'America/Argentina/Buenos_Aires' },
  },
];
export const BOINA_FROM = Date.parse('2026-12-13T00:00:00-03:00');

const forced = params.has('together') ? true : params.has('apart') ? false : null;
// the visit going on now (or null): same pocket, its city on both phones
export const visit = (now = Date.now()) => {
  if (forced === false) return null;
  if (forced) return VISITS[VISITS.length - 1];
  return VISITS.find((v) => now >= v.from && now < v.to) || null;
};
export const together = (now = Date.now()) => !!visit(now);

// What a worm wears: the boina, unless their person picked something else after BOINA_FROM
// (`accAt`, set by the worm editor).
export function wornAcc(design = {}) {
  if (design.acc === 'boina') return 'boina';
  if ((design.accAt || 0) >= BOINA_FROM) return design.acc;
  return 'boina';
}

// Their member row as the pocket sees it: in the visit's city while it's on.
export const seen = (m) => { const v = m && visit(); return v ? { ...m, place: { ...(m.place || {}), ...v.place } } : m; };
