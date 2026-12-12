// Raw score (out of 40) to IELTS band.
const ACADEMIC = [[39, 9], [37, 8.5], [35, 8], [33, 7.5], [30, 7], [27, 6.5], [23, 6], [19, 5.5], [15, 5], [13, 4.5], [10, 4], [8, 3.5], [6, 3], [4, 2.5], [2, 2], [1, 1], [0, 0]];
const GENERAL = [[40, 9], [39, 8.5], [37, 8], [36, 7.5], [34, 7], [32, 6.5], [30, 6], [27, 5.5], [23, 5], [19, 4.5], [15, 4], [12, 3.5], [9, 3], [6, 2.5], [3, 2], [1, 1], [0, 0]];

export function toBand(raw, total = 40, kind = 'academic') {
  // Scale partial tests to 40 so a single passage still gives a band estimate
  const scaled = total === 40 ? raw : Math.round((raw / Math.max(1, total)) * 40);
  const table = kind === 'general' ? GENERAL : ACADEMIC;
  for (const [min, band] of table) if (scaled >= min) return band;
  return 0;
}

export const fmtBand = (b) => (b == null ? '–' : Number(b).toFixed(1));
