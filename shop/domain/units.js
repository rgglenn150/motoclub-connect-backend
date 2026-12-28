const refuse = (message) => ({ ok: false, message });

function parseDecimal(text, places) {
  const clean = text.trim();
  if (clean === '') return refuse('Enter a number');
  if (/^[-−]\s*[\d.,]*\d/.test(clean)) return refuse("Can't be below zero");
  const plain = /^\d{1,3}(,\d{3})+(\.\d*)?$/.test(clean)
    ? clean.replaceAll(',', '')
    : clean;
  const match = /^(\d*)(?:\.(\d*))?$/.exec(plain);
  const whole = match?.[1] ?? '';
  const decimals = match?.[2] ?? '';
  if (!match || whole + decimals === '') return refuse('Enter a number');
  if (decimals.length > places) {
    return refuse(
      places === 0
        ? 'Use a whole number'
        : `Use at most ${places} decimal places`
    );
  }
  const value = Number(whole + decimals.padEnd(places, '0'));
  return Number.isSafeInteger(value)
    ? { ok: true, value }
    : refuse('That number is too large');
}

export const parseMoney = (text) => parseDecimal(text, 2);
export const parseGrams = (text) => parseDecimal(text, 2);
export const parsePercent = (text) => parseDecimal(text, 2);
export const parseKilowatts = (text) => parseDecimal(text, 3);
export const parseWhole = (text) => parseDecimal(text, 0);

export function parseAmount(text, unit) {
  if (unit === 'meter') return parseDecimal(text, 2);
  const pieces = parseWhole(text);
  if (!pieces.ok) return pieces;
  const value = pieces.value * 100;
  return Number.isSafeInteger(value)
    ? { ok: true, value }
    : refuse('That number is too large');
}

/** Blank hours or minutes count as zero. */
export function parseDuration(hoursText, minutesText) {
  const hours = parseWhole(hoursText.trim() || '0');
  if (!hours.ok) return hours;
  const minutes = parseWhole(minutesText.trim() || '0');
  if (!minutes.ok) return minutes;
  if (minutes.value > 59) return refuse('Minutes go from 0 to 59');
  const value = hours.value * 60 + minutes.value;
  return Number.isSafeInteger(value)
    ? { ok: true, value }
    : refuse('That number is too large');
}

function withPlaces(value, places) {
  const digits = Math.abs(value)
    .toString()
    .padStart(places + 1, '0');
  return {
    whole: digits.slice(0, digits.length - places),
    decimals: digits.slice(digits.length - places),
  };
}
const groupThousands = (whole) => whole.replace(/\B(?=(\d{3})+$)/g, ',');
const trimDecimals = (decimals) => decimals.replace(/0+$/, '');
const minus = (value) => (value < 0 ? '−' : '');

/** Text for a form field: no symbol, no commas, no needless zeros. */
export function plainNumber(value, places) {
  if (places === 0) return String(value);
  const { whole, decimals } = withPlaces(value, places);
  const rest = trimDecimals(decimals);
  return `${value < 0 ? '-' : ''}${whole}${rest && `.${rest}`}`;
}

export function formatMoney(centavos, symbol) {
  const { whole, decimals } = withPlaces(centavos, 2);
  return `${minus(centavos)}${symbol}${groupThousands(whole)}.${decimals}`;
}

export function formatGrams(centigrams) {
  const { whole, decimals } = withPlaces(centigrams, 2);
  const rest = trimDecimals(decimals);
  return `${minus(centigrams)}${groupThousands(whole)}${rest && `.${rest}`} g`;
}

export const formatSignedGrams = (centigrams) =>
  (centigrams > 0 ? '+' : '') + formatGrams(centigrams);

export function formatAmount(hundredths, unit) {
  const { whole, decimals } = withPlaces(hundredths, 2);
  const rest = trimDecimals(decimals);
  const name =
    unit === 'meter' ? 'm' : Math.abs(hundredths) === 100 ? 'pc' : 'pcs';
  return `${minus(hundredths)}${groupThousands(whole)}${rest && `.${rest}`} ${name}`;
}

export const formatSignedAmount = (hundredths, unit) =>
  (hundredths > 0 ? '+' : '') + formatAmount(hundredths, unit);

export function formatDuration(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [
    hours > 0 && `${groupThousands(String(hours))} h`,
    (rest > 0 || hours === 0) && `${rest} min`,
  ]
    .filter(Boolean)
    .join(' ');
}

export const formatPercent = (basisPoints) => `${plainNumber(basisPoints, 2)}%`;

/** The one place where amounts are rounded: to the nearest whole unit, halves up. */
export function divideHalfUp(numerator, denominator) {
  if (denominator <= 0n || numerator < 0n)
    throw new RangeError(
      'divideHalfUp needs a positive divisor and no negative amounts'
    );
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/** The cost of one piece or meter, only for showing. Prices use the exact pack price and size. */
export const costOfOne = (packPrice, packSize) =>
  Number(divideHalfUp(BigInt(packPrice) * 100n, BigInt(packSize)));
