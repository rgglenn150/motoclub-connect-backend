import { backupStatus, dailyFrom } from './backup/daily.js';
import { pickRates } from './domain/pricing.js';
import { isLocked, QUOTE_STATUSES } from './domain/quote-status.js';
import { isLow, spoolLabel } from './domain/stock.js';
import { groupSupplies } from './domain/supplies.js';
import { keyStatus } from './keys.js';
import { suggestCustomers } from './services/customers.js';
import {
  getOrder,
  listOrders,
  orderOfQuote,
  totalOwed,
} from './services/orders.js';
import { listHistory } from './services/history.js';
import * as reports from './services/reports.js';
import { getPrint, listPrints } from './services/prints.js';
import { getQuote, listQuotes } from './services/quotes.js';
import { getSettings, shopToday } from './services/settings.js';
import { getSpool, listSpools } from './services/spools.js';
import { getSupply, listSupplies, supplyIsLow } from './services/supplies.js';

/**
 * Everything one page needs, in one request (research R14).
 * Each function gets the records, the number in the address and the search options. Null means "not found".
 */
const ORDER_VIEWS = ['open', 'unpaid', 'delivered', 'cancelled'];

/** What can be picked: everything in use, plus archived ones that are already in the quote. */
async function withUsed(inUse, usedIds, get) {
  const others = [];
  for (const id of new Set(usedIds)) {
    if (!inUse.some((item) => item.id === id)) others.push(await get(id));
  }
  return [...inUse, ...others];
}

export async function choices(
  records,
  quote,
  { keepArchivedSpools = true } = {}
) {
  const spools = await withUsed(
    await listSpools(records, { archived: false }),
    keepArchivedSpools ? (quote?.filaments ?? []).map((f) => f.spoolId) : [],
    (id) => getSpool(records, id)
  );
  const supplies = await withUsed(
    await listSupplies(records, { archived: false }),
    (quote?.supplies ?? []).map((s) => s.supplyId),
    (id) => getSupply(records, id)
  );
  return {
    spools: spools.map((s) => ({
      id: s.id,
      label: spoolLabel(s),
      price: s.price,
      netWeight: s.netWeight,
      gramsLeft: s.gramsLeft,
      archived: s.archivedAt !== null,
    })),
    supplies: supplies.map((s) => ({
      id: s.id,
      name: s.name,
      unit: s.unit,
      packPrice: s.packPrice,
      packSize: s.packSize,
      amountLeft: s.amountLeft,
      archived: s.archivedAt !== null,
    })),
  };
}

const quoteForm = async (records, settings, quote) => ({
  ...(await choices(records, quote)),
  currentRates: pickRates(settings),
  defaultPackaging: settings.packagingPerPiece,
});

const groupNames = (supplies) =>
  groupSupplies(supplies).flatMap(({ group }) => group ?? []);

export const me = async (records) => ({
  shopName: (await getSettings(records)).shopName,
});

export const settings = async (records) => ({
  settings: await getSettings(records),
  backup: await backupStatus(records, dailyFrom(process.env) !== null),
  key: await keyStatus(records),
});

export const customers = async (records, _id, { search }) => ({
  customers: await suggestCustomers(records, search),
});

export async function quotes(records, _id, { search, status }) {
  const { timeZone } = await getSettings(records);
  const known = QUOTE_STATUSES.find((s) => s === status);
  return {
    quotes: await listQuotes(records, { search, status: known }),
    timeZone,
  };
}

export async function newQuote(records) {
  const shop = await getSettings(records);
  return {
    form: await quoteForm(records, shop, null),
    ratesToCheck: shop.ratesToCheck,
  };
}

export async function quote(records, id) {
  const found = await getQuote(records, id);
  if (!found) return null;
  const shop = await getSettings(records);
  return {
    quote: found,
    order: await orderOfQuote(records, id),
    form: isLocked(found.status) ? null : await quoteForm(records, shop, found),
    shopName: shop.shopName,
    ratesToCheck: shop.ratesToCheck,
  };
}

export async function spools(records, _id, { archived }) {
  const { currencySymbol, lowStockLevel } = await getSettings(records);
  const found = await listSpools(records, { archived });
  return {
    spools: found.map((s) => ({
      ...s,
      low: isLow(s.gramsLeft, lowStockLevel),
    })),
    currencySymbol,
  };
}

export async function spool(records, id) {
  const found = await getSpool(records, id);
  if (!found) return null;
  const { currencySymbol, lowStockLevel, timeZone } =
    await getSettings(records);
  return {
    spool: { ...found, low: isLow(found.gramsLeft, lowStockLevel) },
    currencySymbol,
    timeZone,
  };
}

const withLow = (supply) => ({ ...supply, low: supplyIsLow(supply) });

export async function supplies(records, _id, { search, archived, low }) {
  const { currencySymbol } = await getSettings(records);
  const inUse = await listSupplies(records, { archived: false });
  const found = await listSupplies(records, { archived, search, low });
  return {
    supplies: found.map(withLow),
    inUse: inUse.length,
    groups: groupNames(inUse),
    currencySymbol,
  };
}

export async function supply(records, id) {
  const found = await getSupply(records, id);
  if (!found) return null;
  const { currencySymbol, timeZone } = await getSettings(records);
  const inUse = await listSupplies(records, { archived: false });
  return {
    supply: withLow(found),
    groups: groupNames(inUse),
    currencySymbol,
    timeZone,
  };
}

export async function orders(records, _id, { search, view }) {
  const { currencySymbol } = await getSettings(records);
  return {
    orders: await listOrders(records, {
      view: ORDER_VIEWS.find((v) => v === view) ?? 'open',
      search,
    }),
    owed: await totalOwed(records),
    hasOrders: (await records.find('orders')).length > 0,
    currencySymbol,
    today: await shopToday(records),
  };
}

export async function order(records, id) {
  const found = await getOrder(records, id);
  if (!found) return null;
  return {
    order: found,
    today: await shopToday(records),
    ...(await choices(records, found.quote, { keepArchivedSpools: false })),
  };
}

export const history = async (records, _id, { area, before }) => ({
  ...(await listHistory(records, { area, before })),
  timeZone: (await getSettings(records)).timeZone,
});

const reportPage =
  (report) =>
  (records, _id, { month }) =>
    report(records, { month });
export const overviewReport = reportPage(reports.overview);
export const expensesReport = reportPage(reports.expenses);
export const filamentReport = reportPage(reports.filament);
export const printsReport = reportPage(reports.prints);
export const ordersReport = reportPage(reports.orders);

export const prints = async (records, _id, { failed }) => ({
  prints: await listPrints(records, { failedOnly: failed }),
  today: await shopToday(records),
  ...(await choices(records, null)),
});

export async function print(records, id) {
  const found = await getPrint(records, id);
  return found && { print: found };
}
