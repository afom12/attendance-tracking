// Ethiopian public holidays for a Gregorian year. Holidays with a fixed date in the Ethiopian calendar
// are converted; Easter is calculated. The Muslim holidays follow the moon and are announced each year,
// so they are NOT guessed: they are returned as a list for HR to add by hand.

// Ethiopian date -> Gregorian 'YYYY-MM-DD' (through the Julian day number).
export function ethiopianToGregorian(year, month, day) {
  const jdn = 1723856 + 365 * year + Math.floor(year / 4) + 30 * month + day - 31;
  const a = jdn + 32044, b = Math.floor((4 * a + 3) / 146097), c = a - Math.floor(146097 * b / 4);
  const d = Math.floor((4 * c + 3) / 1461), e = c - Math.floor(1461 * d / 4), m = Math.floor((5 * e + 2) / 153);
  const D = e - Math.floor((153 * m + 2) / 5) + 1, M = m + 3 - 12 * Math.floor(m / 10), Y = 100 * b + d - 4800 + Math.floor(m / 10);
  return `${Y}-${String(M).padStart(2, '0')}-${String(D).padStart(2, '0')}`;
}
// Orthodox Easter (Fasika): the Julian-calendar Easter, moved to the Gregorian calendar (13 days, 1900-2099).
export function orthodoxEaster(year) {
  const a = year % 4, b = year % 7, c = year % 19, d = (19 * c + 15) % 30, e = (2 * a + 4 * b - d + 34) % 7;
  const month = Math.floor((d + e + 114) / 31), day = (d + e + 114) % 31 + 1;
  return new Date(Date.UTC(year, month - 1, day + 13)).toISOString().slice(0, 10);
}
const FIXED = [   // [Ethiopian month, day, name]
  [1, 1, 'Enkutatash (Ethiopian New Year)'], [1, 17, 'Meskel (Finding of the True Cross)'],
  [5, 11, 'Timkat (Epiphany)'], [6, 23, 'Adwa Victory Day'], [8, 27, 'Patriots Victory Day'], [9, 20, 'Downfall of the Derg'],
];
export const ANNOUNCED = ['Eid al-Fitr (end of Ramadan)', 'Eid al-Adha (Arafa)', 'Mawlid (birthday of the Prophet)'];

export function ethiopianHolidays(gYear) {
  const out = [{ date: `${gYear}-01-07`, name: 'Genna (Ethiopian Christmas)' }, { date: `${gYear}-05-01`, name: 'International Labour Day' }];
  // A Gregorian year overlaps two Ethiopian years (gYear - 8 until 10 September, then gYear - 7).
  for (const ey of [gYear - 8, gYear - 7])
    for (const [m, d, name] of FIXED) { const date = ethiopianToGregorian(ey, m, d); if (date.startsWith(gYear + '-')) out.push({ date, name }); }
  const easter = orthodoxEaster(gYear), friday = new Date(Date.parse(easter) - 2 * 864e5).toISOString().slice(0, 10);
  out.push({ date: friday, name: 'Siklet (Good Friday)' }, { date: easter, name: 'Fasika (Easter)' });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
