import { calendarDate, monthOf } from '../domain/dates.js';
import {
  expensesReport,
  filamentReport,
  monthToShow,
  ordersReport,
  overviewReport,
  printsReport,
} from '../domain/reports.js';
import { getSettings, shopToday } from './settings.js';
import { listSpools } from './spools.js';

/**
 * Reads what each report needs; domain/reports.js works it out. Nothing is stored (Weeboo-3D-App spec 009).
 */
const PRINT_COSTS =
  'orderId title printedOn good failed currencySymbol totalCost cancelledAt';
const READ = {
  quotes: (records) =>
    read(
      records,
      'quotes',
      'title quantity status decidedAt currencySymbol finalPrice totalCost packagingCost timeCost'
    ),
  orders: (records) => read(records, 'orders', 'quoteId stage createdAt'),
  // The history knows when an order was delivered or cancelled
  events: (records) =>
    read(records, 'events', 'action records changes createdAt', {
      action: { $in: ['order.stage', 'order.cancelled'] },
    }),
  prints: (records) => read(records, 'prints', PRINT_COSTS),
  payments: (records) =>
    read(records, 'payments', 'orderId kind amount paidOn cancelledAt'),
  expenses: (records) => read(records, 'expenses'),
  movements: (records) =>
    read(
      records,
      'supply_movements',
      'supplyId kind change packs packSize packPrice currencySymbol printId createdAt',
      { kind: { $in: ['purchase', 'used'] }, printId: null }
    ),
  supplies: (records) => read(records, 'supplies', 'name'),
  spools: async (records) => [
    ...(await listSpools(records, { archived: false })),
    ...(await listSpools(records, { archived: true })),
  ],
  printDetails: (records) =>
    read(
      records,
      'prints',
      `${PRINT_COSTS} printMinutes wentWrong filamentCost electricityCost wearCost suppliesCost filaments`
    ),
};
const read = (records, name, fields = '', filter = {}) =>
  records.find(name, filter, { _id: 1 }, 0, fields.split(' ').filter(Boolean));

/** The first month with something to report, so every report can go back equally far. */
async function firstMonth(records, timeZone) {
  const first = async (name, field, filter) => {
    const [found] = await records.find(name, filter, { [field]: 1 }, 1, [
      field,
    ]);
    const value = found?.[field];
    return value instanceof Date ? calendarDate(value, timeZone) : value;
  };
  const days = [
    await first('prints', 'printedOn'),
    await first('payments', 'paidOn'),
    await first('expenses', 'spentOn'),
    await first('supply_movements', 'createdAt', { kind: 'purchase' }),
    await first('orders', 'createdAt'),
    await first('quotes', 'decidedAt', { decidedAt: { $ne: null } }),
  ].filter(Boolean);
  return days.length > 0 ? monthOf(days.sort()[0]) : undefined;
}

const reportOf =
  (work, needs) =>
  async (records, { month }) => {
    const { currencySymbol, timeZone } = await getSettings(records);
    const today = await shopToday(records);
    const shop = {
      symbol: currencySymbol,
      timeZone,
      today,
      first: await firstMonth(records, timeZone),
    };
    for (const name of needs) {
      shop[name === 'printDetails' ? 'prints' : name] =
        await READ[name](records);
    }
    return work(shop, monthToShow(month, today));
  };

const ORDERS = ['quotes', 'orders', 'events'];
const SPENDING = ['expenses', 'movements', 'supplies'];
export const overview = reportOf(overviewReport, [
  ...ORDERS,
  ...SPENDING,
  'prints',
  'payments',
]);
export const expenses = reportOf(expensesReport, SPENDING);
export const filament = reportOf(filamentReport, ['printDetails', 'spools']);
export const prints = reportOf(printsReport, ['printDetails']);
export const orders = reportOf(ordersReport, [...ORDERS, 'prints']);
