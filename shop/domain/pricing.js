import { divideHalfUp } from './units.js';

export function pickRates(source) {
  const {
    electricityPerKwh,
    printerWatts,
    wearPerHour,
    failureBp,
    markupBp,
    timePerHour,
    minimumPrice,
    roundingStep,
    currencySymbol,
  } = source;
  return {
    electricityPerKwh,
    printerWatts,
    wearPerHour,
    failureBp,
    markupBp,
    timePerHour,
    minimumPrice,
    roundingStep,
    currencySymbol,
  };
}

function toNumber(value) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError('The price is too large to calculate');
  return Number(value);
}
const sum = (costs) => costs.reduce((total, cost) => total + cost, 0n);

/** The lines that quotes and prints share, for the whole job. Each one is rounded to the centavo. */
function costLines(minutes, rates, filaments, supplies) {
  const filamentCosts = filaments.map((f) =>
    divideHalfUp(f.grams * BigInt(f.spoolPrice), BigInt(f.spoolNetWeight))
  );
  const supplyCosts = supplies.map((s) =>
    divideHalfUp(s.amount * BigInt(s.packPrice), BigInt(s.packSize))
  );
  return {
    filamentCosts,
    filament: sum(filamentCosts),
    // minutes × watts ÷ 60 ÷ 1,000 = kWh
    electricity: divideHalfUp(
      minutes * BigInt(rates.printerWatts) * BigInt(rates.electricityPerKwh),
      60000n
    ),
    wear: divideHalfUp(minutes * BigInt(rates.wearPerHour), 60n),
    supplyCosts,
    supply: sum(supplyCosts),
  };
}

/** What a finished print really cost. There is no failure allowance, because failed prints are logged themselves. */
export function pricePrint(minutes, rates, filaments, supplies) {
  const lines = costLines(
    BigInt(minutes),
    rates,
    filaments.map((f) => ({ ...f, grams: BigInt(f.grams) })),
    supplies.map((s) => ({ ...s, amount: BigInt(s.amount) }))
  );
  return {
    filaments: lines.filamentCosts.map(toNumber),
    filament: toNumber(lines.filament),
    electricity: toNumber(lines.electricity),
    wear: toNumber(lines.wear),
    supplies: lines.supplyCosts.map(toNumber),
    supply: toNumber(lines.supply),
    total: toNumber(
      lines.filament + lines.electricity + lines.wear + lines.supply
    ),
  };
}

/**
 * Round each line, add them, mark up the production cost only, add the owner's time,
 * raise to the minimum price if lower, then round up to the step.
 */
export function priceQuote(inputs, rates, filaments, supplies = []) {
  const quantity = BigInt(inputs.quantity);
  const { filamentCosts, filament, electricity, wear, supplyCosts, supply } =
    costLines(
      BigInt(inputs.printMinutes) * quantity,
      rates,
      filaments.map((f) => ({
        ...f,
        grams: BigInt(f.gramsPerPiece) * quantity,
      })),
      supplies.map((s) => ({
        ...s,
        amount: BigInt(s.amountPerPiece) * quantity,
      }))
    );
  // Supplies are added after printing, so a failed print does not waste them.
  const failure = divideHalfUp(
    (filament + electricity + wear) * BigInt(rates.failureBp),
    10000n
  );
  const packaging = BigInt(inputs.packagingPerPiece) * quantity;
  const production =
    filament + electricity + wear + failure + supply + packaging;
  const time = divideHalfUp(
    BigInt(inputs.designMinutes + inputs.finishingMinutes) *
      BigInt(rates.timePerHour),
    60n
  );

  const beforeRounding =
    production +
    divideHalfUp(production * BigInt(rates.markupBp), 10000n) +
    time;
  const minimum = BigInt(rates.minimumPrice);
  const minimumUsed = beforeRounding < minimum;
  const step = BigInt(rates.roundingStep);
  const base = minimumUsed ? minimum : beforeRounding;
  const suggested = ((base + step - 1n) / step) * step;

  return {
    filaments: filamentCosts.map(toNumber),
    filament: toNumber(filament),
    electricity: toNumber(electricity),
    wear: toNumber(wear),
    failure: toNumber(failure),
    supplies: supplyCosts.map(toNumber),
    supply: toNumber(supply),
    packaging: toNumber(packaging),
    production: toNumber(production),
    time: toNumber(time),
    total: toNumber(production + time),
    beforeRounding: toNumber(beforeRounding),
    suggested: toNumber(suggested),
    minimumUsed,
  };
}

const UNUSUAL_WEIGHT = 500_000; // 5 kg
const UNUSUAL_TIME = 200 * 60; // 200 hours

/** Slips such as 23806 instead of 238.06 g (FR-020). It only asks; it never blocks. */
export const looksUnusual = (gramsPerPiece, printMinutes) => ({
  weight: gramsPerPiece > UNUSUAL_WEIGHT,
  time: printMinutes > UNUSUAL_TIME,
});
