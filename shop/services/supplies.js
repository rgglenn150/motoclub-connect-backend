import { changesOf, SUPPLY_DETAILS } from '../domain/changes.js';
import { isLow } from '../domain/stock.js';
import {
  checkCount,
  checkFirstCount,
  checkUse,
  checkWhole,
  purchaseChange,
} from '../domain/supplies.js';
import { done, invalid, refuse } from '../result.js';
import {
  check,
  newSupplySchema,
  supplyCountSchema,
  supplyDetailsSchema,
  supplyPurchaseSchema,
  supplyUseSchema,
} from '../validation.js';
import { addBought } from './expenses.js';
import { boughtEntry, record, supplyEntry, supplyLine } from './history.js';
import { by, fold, matcher } from './search.js';
import { getSettings } from './settings.js';

/** Undefined when every given amount fits the unit. Blank amounts are skipped. */
function wrongAmounts(unit, amounts) {
  const problems = Object.entries(amounts).flatMap(([field, amount]) => {
    const problem = amount == null ? null : checkWhole(amount, unit);
    return problem ? [[field, problem]] : [];
  });
  return problems.length > 0
    ? invalid(Object.fromEntries(problems))
    : undefined;
}

export const supplyIsLow = (supply) =>
  supply.lowLevel !== null && isLow(supply.amountLeft, supply.lowLevel);

export async function listSupplies(
  records,
  { archived, search = '', low = false }
) {
  const supplies = await records.find('supplies', {
    archivedAt: archived ? { $ne: null } : null,
  });
  const left = await records.sums('supply_movements', 'supplyId', '$change');
  const matches = matcher(search);
  return supplies
    .map((supply) => ({ ...supply, amountLeft: left.get(supply.id) ?? 0 }))
    .filter((supply) => matches(supply.name, supply.group))
    .filter((supply) => !low || supplyIsLow(supply))
    .sort(
      by(
        (s) => fold(s.name),
        (s) => s.id
      )
    );
}

/** The history is newest first. */
export async function getSupply(records, id) {
  const supply = await records.get('supplies', id);
  if (!supply) return null;
  const history = await records.find(
    'supply_movements',
    { supplyId: id },
    { _id: -1 }
  );
  const amountLeft = history.reduce((sum, entry) => sum + entry.change, 0);
  return { ...supply, history, amountLeft };
}

export async function addSupply(records, input, today) {
  const parsed = check(newSupplySchema, input);
  if (!parsed.ok) return parsed;
  const { amountLeft, expense, ...details } = parsed.data;
  const first = amountLeft ?? details.packSize;
  const wrong = wrongAmounts(details.unit, {
    packSize: details.packSize,
    amountLeft,
    lowLevel: details.lowLevel,
  });
  if (wrong) return wrong;
  const problem = checkFirstCount(first);
  if (problem) return invalid({ amountLeft: problem });
  const id = await records.insert('supplies', details);
  await records.insert('supply_movements', {
    supplyId: id,
    kind: 'opening',
    change: first,
  });
  await record(
    records,
    supplyEntry(
      'supply.added',
      { ...details, id },
      { lines: [supplyLine(id, details, first)] }
    )
  );
  await addBought(records, 'supplies', details.name, expense, today);
  return done({ id });
}

async function supplyChanges(records, before, after) {
  const { currencySymbol } = await getSettings(records);
  return changesOf(before, after, SUPPLY_DETAILS, currencySymbol);
}

/** Checks the input, then runs a change with what is recorded right now. */
async function change(records, id, schema, input, save) {
  const parsed = check(schema, input);
  if (!parsed.ok) return parsed;
  const supply = await getSupply(records, id);
  if (!supply) return refuse('not_found', 'This supply no longer exists.');
  return (await save(supply, parsed.data)) ?? done(null);
}

export const editSupply = (records, id, input) =>
  change(records, id, supplyDetailsSchema, input, async (supply, details) => {
    const { packSize, lowLevel } = details;
    const wrong = wrongAmounts(supply.unit, { packSize, lowLevel });
    if (wrong) return wrong;
    await records.update('supplies', id, details);
    const now = { ...supply, ...details };
    const changes = await supplyChanges(records, supply, now);
    if (changes.length > 0) {
      await record(records, supplyEntry('supply.edited', now, { changes }));
    }
  });

/** Adds what was bought and makes its price the one new quotes use. */
export const buySupply = (records, id, input) =>
  change(records, id, supplyPurchaseSchema, input, async (supply, bought) => {
    const { packs, packSize, packPrice } = bought;
    const wrong = wrongAmounts(supply.unit, { packSize });
    if (wrong) return wrong;
    const { currencySymbol } = await getSettings(records);
    await records.insert('supply_movements', {
      supplyId: id,
      kind: 'purchase',
      change: purchaseChange(packs, packSize),
      ...bought,
      currencySymbol,
    });
    await records.update('supplies', id, { packSize, packPrice });
    await record(
      records,
      boughtEntry(
        supply,
        { ...bought, change: purchaseChange(packs, packSize) },
        currencySymbol,
        {
          changes: await supplyChanges(records, supply, {
            ...supply,
            packSize,
            packPrice,
          }),
        }
      )
    );
  });

export const recordUse = (records, id, input) =>
  change(records, id, supplyUseSchema, input, async (supply, used) => {
    const { amount, reason } = used;
    const wrong = wrongAmounts(supply.unit, { amount });
    if (wrong) return wrong;
    const use = checkUse({
      amount,
      left: supply.amountLeft,
      unit: supply.unit,
    });
    if (!use.ok) return invalid({ amount: use.message });
    await records.insert('supply_movements', {
      supplyId: id,
      kind: 'used',
      change: use.change,
      reason,
      // Copied, as prints do, so the reports know what it cost
      packSize: supply.packSize,
      packPrice: supply.packPrice,
      currencySymbol: (await getSettings(records)).currencySymbol,
    });
    await record(
      records,
      supplyEntry('supply.used', supply, {
        reason,
        lines: [supplyLine(id, supply, use.change)],
      })
    );
  });

export const correctSupply = (records, id, input) =>
  change(records, id, supplyCountSchema, input, async (supply, counted) => {
    const { amountLeft, reason } = counted;
    const wrong = wrongAmounts(supply.unit, { amountLeft });
    if (wrong) return wrong;
    const correction = checkCount(amountLeft, supply.amountLeft);
    if (!correction.ok) return invalid({ amountLeft: correction.message });
    await records.insert('supply_movements', {
      supplyId: id,
      kind: 'correction',
      change: correction.change,
      reason,
    });
    await record(
      records,
      supplyEntry('supply.counted', supply, {
        reason,
        lines: [supplyLine(id, supply, correction.change, true)],
      })
    );
  });

async function setArchived(records, id, archivedAt) {
  const supply = await records.get('supplies', id);
  if (!supply) return refuse('not_found', 'This supply no longer exists.');
  await records.update('supplies', id, { archivedAt });
  if (Boolean(supply.archivedAt) !== Boolean(archivedAt)) {
    const action = archivedAt ? 'supply.archived' : 'supply.restored';
    await record(records, supplyEntry(action, supply));
  }
  return done(null);
}

export const archiveSupply = (records, id) =>
  setArchived(records, id, new Date());
export const restoreSupply = (records, id) => setArchived(records, id, null);
