import { orderNumber } from '../domain/dates.js';
import { pricePrint } from '../domain/pricing.js';
import { spoolLabel } from '../domain/stock.js';
import { checkWhole } from '../domain/supplies.js';
import { formatAmount, formatGrams } from '../domain/units.js';
import { done, invalid, refuse } from '../result.js';
import { cancelSchema, check, printSchema } from '../validation.js';
import { printEntry, printLines, record } from './history.js';
import { getSettings, shopToday } from './settings.js';
import { getSpool } from './spools.js';
import { getSupply } from './supplies.js';

function totals(rows, idOf, amountOf) {
  const sums = new Map();
  for (const row of rows) {
    sums.set(idOf(row), (sums.get(idOf(row)) ?? 0) + amountOf(row));
  }
  return sums;
}

/** Newest first, by the day they were printed. */
export async function listPrints(records, { failedOnly }) {
  const prints = await records.find(
    'prints',
    failedOnly ? { failed: { $gt: 0 } } : {},
    { printedOn: -1, _id: -1 }
  );
  return prints.map((print) => ({
    ...print,
    grams: print.filaments.reduce((sum, f) => sum + f.grams, 0),
  }));
}

export const getPrint = (records, id) => records.get('prints', id);

/** The spools a print used, with the prices it copies. Problems are added per row. */
async function takeSpools(records, filaments, gramsBySpool, problems) {
  const used = [];
  for (const [index, f] of filaments.entries()) {
    const spool = await getSpool(records, f.spoolId);
    if (!spool || spool.archivedAt) {
      problems[`filaments.${index}.spoolId`] = spool
        ? 'This spool is archived. Restore it or pick another one'
        : 'This spool no longer exists. Pick another one';
      continue;
    }
    // Marked on the last row of the spool, where the total goes over.
    const isLastRow =
      filaments.findLastIndex((other) => other.spoolId === spool.id) === index;
    if (isLastRow && gramsBySpool.get(spool.id) > spool.netWeight) {
      problems[`filaments.${index}.grams`] =
        `A full spool holds ${formatGrams(spool.netWeight)}. Add a second spool for the rest`;
    }
    used.push({
      spool,
      row: {
        ...f,
        spoolLabel: spoolLabel(spool),
        spoolPrice: spool.price,
        spoolNetWeight: spool.netWeight,
      },
    });
  }
  return used;
}

async function takeSupplies(records, supplies, problems) {
  const used = [];
  for (const [index, s] of supplies.entries()) {
    const supply = await getSupply(records, s.supplyId);
    if (!supply) {
      problems[`supplies.${index}.supplyId`] =
        'This supply no longer exists. Pick another one';
      continue;
    }
    const wrong = checkWhole(s.amount, supply.unit);
    if (wrong) problems[`supplies.${index}.amount`] = wrong;
    const { name, unit, packPrice, packSize } = supply;
    used.push({ supply, row: { ...s, name, unit, packPrice, packSize } });
  }
  return used;
}

/**
 * Saves a print with its cost and takes what it used out of stock, all together or not at all.
 * `mark` says who added it, when that wasn't the owner on screen.
 * If more was used than is recorded, the count was wrong: the owner confirms with countIsWrong, and a correction is recorded first.
 */
export async function logPrint(records, input, today, mark = {}) {
  const parsed = check(printSchema, input);
  if (!parsed.ok) return parsed;
  const {
    filaments,
    supplies,
    countIsWrong,
    orderId,
    title: ownTitle,
    ...fields
  } = parsed.data;
  if (fields.printedOn > (today ?? (await shopToday(records)))) {
    return invalid({ printedOn: "Can't be in the future" });
  }
  if (orderId === null && !ownTitle) {
    return invalid({ title: 'Enter what you printed' });
  }
  const [saved] = await records.find('prints', {
    requestKey: fields.requestKey,
  });
  if (saved) return done({ id: saved.id });

  let title = ownTitle ?? '';
  if (orderId !== null) {
    const order = await records.get('orders', orderId);
    if (!order) return refuse('not_found', 'This order no longer exists.');
    if (order.stage === 'cancelled') {
      return refuse(
        'not_allowed',
        'This order is cancelled. Reopen it before logging a print.'
      );
    }
    title = (await records.get('quotes', order.quoteId)).title;
  }

  const problems = {};
  const gramsBySpool = totals(
    filaments,
    (f) => f.spoolId,
    (f) => f.grams
  );
  const usedSpools = await takeSpools(
    records,
    filaments,
    gramsBySpool,
    problems
  );
  const usedSupplies = await takeSupplies(records, supplies, problems);
  if (Object.keys(problems).length > 0) return invalid(problems);

  const fromSpools = [...gramsBySpool].map(([id, amount]) => {
    const { spool } = usedSpools.find((f) => f.spool.id === id);
    return {
      id,
      amount,
      short: Math.max(amount - spool.gramsLeft, 0),
      label: spoolLabel(spool),
      show: formatGrams,
    };
  });
  const amountBySupply = totals(
    supplies,
    (s) => s.supplyId,
    (s) => s.amount
  );
  const fromSupplies = [...amountBySupply].map(([id, amount]) => {
    const { supply } = usedSupplies.find((s) => s.supply.id === id);
    return {
      id,
      amount,
      short: Math.max(amount - supply.amountLeft, 0),
      label: supply.name,
      show: (short) => formatAmount(short, supply.unit),
    };
  });
  const short = [...fromSpools, ...fromSupplies].filter((use) => use.short > 0);
  if (short.length > 0 && !countIsWrong) {
    return refuse(
      'count_too_low',
      short
        .map((use) => `${use.label}: ${use.show(use.short)} too low`)
        .join('. ')
    );
  }

  const { electricityPerKwh, printerWatts, wearPerHour, currencySymbol } =
    await getSettings(records);
  const rates = { electricityPerKwh, printerWatts, wearPerHour };
  let cost;
  try {
    cost = pricePrint(
      fields.printMinutes,
      rates,
      usedSpools.map((f) => f.row),
      usedSupplies.map((s) => s.row)
    );
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return invalid({
      printMinutes: 'These numbers are too large to calculate',
    });
  }
  const print = {
    ...fields,
    ...mark,
    orderId,
    title,
    ...rates,
    currencySymbol,
    filamentCost: cost.filament,
    electricityCost: cost.electricity,
    wearCost: cost.wear,
    suppliesCost: cost.supply,
    totalCost: cost.total,
    filaments: usedSpools.map(({ row }, i) => ({
      ...row,
      cost: cost.filaments[i],
    })),
    supplies: usedSupplies.map(({ row }, i) => ({
      ...row,
      cost: cost.supplies[i],
    })),
  };
  const printId = await records.insert('prints', print);

  const reason = orderId === null ? title : `${orderNumber(orderId)}, ${title}`;
  const take = async (collection, idField, kind, uses) => {
    const taken = [];
    for (const { id, amount, short: missing } of uses) {
      const movement = { [idField]: id, printId };
      if (missing > 0) {
        await records.insert(collection, {
          ...movement,
          kind: 'correction',
          change: missing,
          reason: `Count was too low for ${reason}`,
        });
        taken.push({ id, change: missing, corrected: true });
      }
      await records.insert(collection, {
        ...movement,
        kind,
        change: -amount,
        reason,
      });
      taken.push({ id, change: -amount, corrected: false });
    }
    return taken;
  };
  const lines = printLines(print, {
    spools: await take('stock_movements', 'spoolId', 'print', fromSpools),
    supplies: await take('supply_movements', 'supplyId', 'used', fromSupplies),
  });
  await record(
    records,
    printEntry(
      'print.logged',
      { ...print, id: printId },
      { reason: print.wentWrong, lines, ...mark }
    )
  );
  return done({ id: printId });
}

/** Puts back what the print took, so each amount is what it was before it. A spool is never filled above its full weight. */
export async function cancelPrint(records, id, input, mark = {}) {
  const parsed = check(cancelSchema, input);
  if (!parsed.ok) return parsed;
  const print = await records.get('prints', id);
  if (!print) return refuse('not_found', 'This print no longer exists.');
  if (print.cancelledAt) {
    return refuse('not_allowed', 'This print is already cancelled.');
  }
  const correction = {
    kind: 'correction',
    reason: `Print cancelled: ${parsed.data.reason}`,
    printId: id,
  };
  const spoolsAlreadyFull = [];
  const putBack = { spools: [], supplies: [] };

  const spoolChanges = totals(
    await records.find('stock_movements', { printId: id }),
    (m) => m.spoolId,
    (m) => m.change
  );
  for (const [spoolId, net] of spoolChanges) {
    const spool = await getSpool(records, spoolId);
    const change = Math.min(-net, spool.netWeight - spool.gramsLeft);
    if (change < -net) spoolsAlreadyFull.push(spoolLabel(spool));
    if (change > 0) {
      await records.insert('stock_movements', {
        ...correction,
        spoolId,
        change,
      });
      putBack.spools.push({ id: spoolId, change, corrected: false });
    }
  }
  const supplyChanges = totals(
    await records.find('supply_movements', { printId: id }),
    (m) => m.supplyId,
    (m) => m.change
  );
  for (const [supplyId, net] of supplyChanges) {
    if (net < 0) {
      await records.insert('supply_movements', {
        ...correction,
        supplyId,
        change: -net,
      });
      putBack.supplies.push({ id: supplyId, change: -net, corrected: false });
    }
  }
  await records.cancel('prints', id, parsed.data.reason);
  await record(
    records,
    printEntry('print.cancelled', print, {
      reason: parsed.data.reason,
      lines: printLines(print, putBack),
      ...mark,
    })
  );
  return done({ spoolsAlreadyFull });
}
