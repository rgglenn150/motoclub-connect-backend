import { changesOf, QUOTE_DETAILS } from '../domain/changes.js';
import { pickRates, priceQuote } from '../domain/pricing.js';
import {
  canChangeStatus,
  canDelete,
  isLocked,
  statusAfterUndo,
} from '../domain/quote-status.js';
import { spoolLabel } from '../domain/stock.js';
import { checkWhole } from '../domain/supplies.js';
import { done, invalid, refuse } from '../result.js';
import {
  check,
  draftSchema,
  priceSchema,
  quoteSchema,
  statusSchema,
} from '../validation.js';
import { customerNamed } from './customers.js';
import { quoteEntry, record } from './history.js';
import { orderOfQuote } from './orders.js';
import { matcher } from './search.js';
import { getSettings } from './settings.js';

const missing = () => refuse('not_found', 'This quote no longer exists.');

const resultFields = (price) => ({
  filamentCost: price.filament,
  electricityCost: price.electricity,
  wearCost: price.wear,
  failureCost: price.failure,
  suppliesCost: price.supply,
  packagingCost: price.packaging,
  productionCost: price.production,
  timeCost: price.time,
  totalCost: price.total,
  beforeRounding: price.beforeRounding,
  minimumUsed: price.minimumUsed,
  suggestedPrice: price.suggested,
});

export async function getQuote(records, id) {
  const quote = await records.get('quotes', id);
  if (!quote) return null;
  const customer = await records.get('customers', quote.customerId);
  return { ...quote, customer };
}

export async function listQuotes(records, { search = '', status }) {
  const quotes = await records.find('quotes', status ? { status } : {}, {
    _id: -1,
  });
  const names = new Map(
    (await records.find('customers')).map((c) => [c.id, c.name])
  );
  const matches = matcher(search);
  return quotes
    .map((q) => ({
      id: q.id,
      title: q.title,
      status: q.status,
      finalPrice: q.finalPrice,
      currencySymbol: q.currencySymbol,
      createdAt: q.createdAt,
      customerName: names.get(q.customerId),
    }))
    .filter((quote) => matches(quote.customerName, quote.title));
}

/** The spools a quote uses, with the prices it copies. Problems are added per row. */
async function pickSpools(records, filaments, before, keep, problems) {
  const used = [];
  for (const [index, f] of filaments.entries()) {
    const earlier = before.find((b) => b.spoolId === f.spoolId);
    if (keep && earlier) {
      const { spoolLabel: label, spoolPrice, spoolNetWeight } = earlier;
      used.push({ ...f, spoolLabel: label, spoolPrice, spoolNetWeight });
      continue;
    }
    const spool = await records.get('spools', f.spoolId);
    if (!spool || (spool.archivedAt && !earlier)) {
      problems[`filaments.${index}.spoolId`] = spool
        ? 'This spool is archived. Pick another one'
        : 'This spool no longer exists. Pick another one';
      continue;
    }
    used.push({
      ...f,
      spoolLabel: spoolLabel(spool),
      spoolPrice: spool.price,
      spoolNetWeight: spool.netWeight,
    });
  }
  return used;
}

async function pickSupplies(records, supplies, before, keep, problems) {
  const parts = [];
  for (const [index, s] of supplies.entries()) {
    const earlier = before.find((b) => b.supplyId === s.supplyId);
    const current = await records.get('supplies', s.supplyId);
    if (!current || (current.archivedAt && !earlier)) {
      problems[`supplies.${index}.supplyId`] = current
        ? 'This supply is archived. Pick another one'
        : 'This supply no longer exists. Pick another one';
      continue;
    }
    const wrong = checkWhole(s.amountPerPiece, current.unit);
    if (wrong) problems[`supplies.${index}.amountPerPiece`] = wrong;
    const { name, unit, packPrice, packSize } =
      keep && earlier ? earlier : current;
    parts.push({ ...s, name, unit, packPrice, packSize });
  }
  return parts;
}

/**
 * Everything about a quote except whose it is, worked out here from the stored rates.
 * rates "keep" reuses what an existing quote was made with. A spool or supply newly added to it uses its price today.
 */
async function workOut(records, quote, existing = null, problems = {}) {
  const { filaments, supplies, finalPrice, rates, ...fields } = quote;
  const keep = rates === 'keep';
  const used = await pickSpools(
    records,
    filaments,
    existing?.filaments ?? [],
    keep,
    problems
  );
  const parts = await pickSupplies(
    records,
    supplies,
    existing?.supplies ?? [],
    keep,
    problems
  );
  if (Object.keys(problems).length > 0) return invalid(problems);

  const copiedRates = pickRates(
    existing && keep ? existing : await getSettings(records)
  );
  let price;
  try {
    price = priceQuote(fields, copiedRates, used, parts);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return invalid({ quantity: 'These numbers are too large to calculate' });
  }

  return done({
    ...fields,
    ...copiedRates,
    ...resultFields(price),
    finalPrice: finalPrice ?? price.suggested,
    filaments: used.map((f, i) => ({ ...f, cost: price.filaments[i] })),
    supplies: parts.map((s, i) => ({ ...s, cost: price.supplies[i] })),
  });
}

/** What a quote would cost, without saving it. */
export async function priceOnly(records, input) {
  const parsed = check(priceSchema, input);
  return parsed.ok ? workOut(records, parsed.data) : parsed;
}

/**
 * Creates or updates a quote. The price is always worked out here; the form's own result is never trusted.
 * `mark` says who added it, when that wasn't the owner on screen. `shownPrice` is what they were shown, if it must still be the same.
 */
export async function saveQuote(records, input, { mark, shownPrice } = {}) {
  const parsed = check(quoteSchema, input);
  if (!parsed.ok) return parsed;
  const { id, customer, ...quote } = parsed.data;

  const existing = id ? await records.get('quotes', id) : null;
  if (id && !existing) return missing();
  if (existing && isLocked(existing.status)) {
    return refuse(
      'locked',
      `This quote is ${existing.status}, so it can't be changed.`
    );
  }
  const problems = {};
  if ('id' in customer && !(await records.get('customers', customer.id))) {
    problems['customer.name'] =
      'This customer no longer exists. Type the name again';
  }
  const worked = await workOut(records, quote, existing, problems);
  if (!worked.ok) return worked;
  if (shownPrice !== undefined && worked.data.suggestedPrice !== shownPrice) {
    return refuse(
      'not_allowed',
      'The price is different now, because a rate, spool or supply changed. Nothing was saved. Look at the new price first.'
    );
  }
  const values = {
    ...worked.data,
    customerId:
      'id' in customer
        ? customer.id
        : await records.insert('customers', customer),
    updatedAt: new Date(),
  };
  if (existing) {
    await records.update('quotes', existing.id, values);
    const now = { ...existing, ...values };
    const changes = changesOf(
      existing,
      now,
      QUOTE_DETAILS,
      existing.currencySymbol,
      now.currencySymbol
    );
    if (changes.length > 0) {
      const entry = quoteEntry('quote.edited', now, { changes, ...mark });
      await record(records, entry);
    }
    return done({ id: existing.id });
  }
  const newId = await records.insert('quotes', { ...values, ...mark });
  const added = { ...values, id: newId };
  await record(records, quoteEntry('quote.added', added, mark));
  return done({ id: newId });
}

/** Drafts this helper added, newest first. Whose they are stays in the shop. */
export async function draftsBy(records, addedBy) {
  const drafts = await records.find(
    'quotes',
    { addedBy, status: 'draft' },
    { _id: -1 }
  );
  return drafts.map(({ customerId: _, ...quote }) => quote);
}

/** Adds a draft, or changes one this helper added that nobody changed since it was seen. */
export async function saveDraftBy(records, addedBy, id, input) {
  const parsed = check(draftSchema, input);
  if (!parsed.ok) return parsed;
  const { customer, shownPrice, seenAt, ...quote } = parsed.data;

  const existing = id === null ? null : await records.get('quotes', id);
  if (id !== null) {
    if (existing?.addedBy !== addedBy) return missing();
    if (existing.status !== 'draft') {
      return refuse(
        'locked',
        `This quote is ${existing.status}, so change it in the shop.`
      );
    }
    if (existing.updatedAt.toISOString() !== seenAt) {
      return refuse(
        'not_allowed',
        'This quote changed in the meantime. Nothing was saved. Look at it again first.'
      );
    }
  }
  const whose =
    existing && !customer
      ? done({ id: existing.customerId })
      : await customerNamed(records, customer?.name);
  if (!whose.ok) return whose;
  return saveQuote(
    records,
    { ...quote, id, customer: whose.data, rates: 'current' },
    { mark: { addedBy }, shownPrice }
  );
}

/** Accepting a quote also creates its order. */
export async function setQuoteStatus(records, id, input) {
  const parsed = check(statusSchema, input);
  if (!parsed.ok) return parsed;
  const status = parsed.data;
  const quote = await records.get('quotes', id);
  if (!quote) return missing();
  if (!canChangeStatus(quote.status, status)) {
    return refuse(
      'not_allowed',
      `This quote is ${quote.status}, so it can't be marked ${status}.`
    );
  }
  const now = new Date();
  await records.update('quotes', id, {
    status,
    ...(status === 'sent' ? { sentAt: now } : { decidedAt: now }),
  });
  const orderId =
    status === 'accepted'
      ? await records.insert('orders', { quoteId: id })
      : null;
  await record(records, quoteEntry(`quote.${status}`, quote, { orderId }));
  return done(null);
}

/** For a wrong tap on Accepted or Declined. It is refused once the order has a print or payment. */
export async function undoQuoteDecision(records, id) {
  const quote = await records.get('quotes', id);
  if (!quote) return missing();
  const status = statusAfterUndo(quote.status, quote.sentAt !== null);
  if (!status) return refuse('not_allowed', 'There is nothing to undo.');
  const order = await orderOfQuote(records, id);
  if (order && !order.empty) {
    return refuse(
      'not_allowed',
      'Its order already has prints or payments. Cancel the order instead.'
    );
  }
  if (order) await records.remove('orders', order.id);
  await records.update('quotes', id, { status, decidedAt: null });
  const orderId = order?.id ?? null;
  await record(records, quoteEntry('quote.undone', quote, { orderId }));
  return done(null);
}

export async function deleteQuote(records, id) {
  const quote = await records.get('quotes', id);
  if (!quote) return missing();
  if (!canDelete(quote.status) || (await orderOfQuote(records, id))) {
    return refuse(
      'not_allowed',
      "An accepted quote can't be deleted. Undo it first."
    );
  }
  await records.remove('quotes', id);
  await record(records, quoteEntry('quote.deleted', quote));
  return done(null);
}
