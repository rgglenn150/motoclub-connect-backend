/**
 * A made-up shop of 12 months for the reports (Weeboo-3D-App spec 009, SC-001), as the database
 * keeps it. The answers in test/domain/reports.test.js were worked out by hand from this.
 * Times are in UTC; the shop is in Manila, 8 hours ahead.
 */
export const MONTHS = Array.from(
  { length: 12 },
  (_, i) => `2027-${String(i + 1).padStart(2, '0')}`
);
const at = (text) => new Date(`${text}:00Z`);
const symbol = '₱';
const active = { cancelledAt: null, cancelReason: null };

export const quote = (id, changes = {}) => ({
  id,
  title: 'Keychain',
  quantity: 1,
  status: 'accepted',
  currencySymbol: symbol,
  // Quoted: 1,000.00 − 400.00 = 600.00 left
  finalPrice: 100_000,
  totalCost: 40_000,
  packagingCost: 1_000,
  timeCost: 9_000,
  decidedAt: at('2027-01-05T02:00'),
  ...changes,
});
export const order = (id, stage = 'delivered', changes = {}) => ({
  id,
  quoteId: id,
  stage,
  createdAt: at('2027-01-05T02:00'),
  ...changes,
});
export const moved = (id, orderId, to, time, action = 'order.stage') => ({
  id,
  action,
  records: [{ kind: 'orders', id: orderId }],
  changes: [{ label: 'Stage', from: 'To do', to }],
  createdAt: at(time),
});
/** 30.00 filament + 6.00 electricity + 4.00 wear = 40.00 */
export const print = (id, printedOn, changes = {}) => ({
  id,
  orderId: null,
  title: 'Test piece',
  printedOn,
  good: 1,
  failed: 0,
  printMinutes: 60,
  wentWrong: null,
  currencySymbol: symbol,
  filamentCost: 3_000,
  electricityCost: 600,
  wearCost: 400,
  suppliesCost: 0,
  totalCost: 4_000,
  filaments: [
    { spoolId: 1, spoolLabel: 'PLA, Green', grams: 3_750, cost: 3_000 },
  ],
  ...active,
  ...changes,
});
export const payment = (id, orderId, paidOn, amount, changes = {}) => ({
  id,
  orderId,
  kind: 'received',
  amount,
  paidOn,
  ...active,
  ...changes,
});
export const expense = (id, spentOn, kind, amount, changes = {}) => ({
  id,
  spentOn,
  kind,
  amount,
  currencySymbol: symbol,
  note: null,
  ...active,
  ...changes,
});
export const bought = (id, time, packs, packPrice, changes = {}) => ({
  id,
  supplyId: 1,
  kind: 'purchase',
  change: packs * 10_000,
  packs,
  packSize: 10_000,
  packPrice,
  currencySymbol: symbol,
  printId: null,
  createdAt: at(time),
  ...changes,
});
export const used = (id, time, amount, changes = {}) => ({
  id,
  supplyId: 1,
  kind: 'used',
  change: -amount,
  packs: null,
  packSize: 10_000,
  packPrice: 15_000,
  currencySymbol: symbol,
  reason: 'gift',
  printId: null,
  createdAt: at(time),
  ...changes,
});

export const empty = {
  symbol,
  timeZone: 'Asia/Manila',
  today: '2027-12-15',
  quotes: [],
  orders: [],
  events: [],
  prints: [],
  payments: [],
  expenses: [],
  movements: [],
  supplies: [{ id: 1, name: 'Key ring' }],
  spools: [
    {
      id: 1,
      material: 'PLA',
      color: 'Green',
      brand: null,
      colorHex: null,
      gramsLeft: 50_000,
      archivedAt: null,
      createdAt: at('2027-01-01T02:00'),
    },
  ],
};

export const year = {
  ...empty,
  quotes: [
    quote(1),
    quote(2, { title: ' KEYCHAIN ', quantity: 5 }),
    quote(3, { title: 'Stand', finalPrice: 50_000, totalCost: 20_000 }),
    quote(4, { title: 'Lamp', decidedAt: at('2027-06-30T16:30') }), // 1 July in Manila
    quote(5, { title: 'Sign', status: 'declined' }),
    quote(6, { title: 'Vase', status: 'sent', decidedAt: null }),
  ],
  orders: [
    order(1),
    order(2),
    order(3, 'cancelled'),
    order(4, 'todo', { createdAt: at('2027-06-30T16:30') }),
  ],
  events: [
    // Delivered in January, moved back, delivered again on 1 February in Manila
    moved(1, 1, 'Delivered', '2027-01-20T02:00'),
    moved(2, 1, 'Ready', '2027-01-21T02:00'),
    moved(3, 1, 'Delivered', '2027-01-31T16:00'),
    moved(4, 2, 'Delivered', '2027-02-28T15:59'),
    moved(5, 3, 'Cancelled', '2027-03-10T02:00', 'order.cancelled'),
  ],
  prints: [
    print(1, '2027-01-10', { orderId: 1 }),
    // A failed one for the same order, and a mistake that doesn't count
    print(2, '2027-01-11', {
      orderId: 1,
      good: 0,
      failed: 1,
      wentWrong: 'Came loose',
    }),
    print(3, '2027-01-12', {
      orderId: 1,
      cancelledAt: at('2027-01-12T05:00'),
      cancelReason: 'x',
    }),
    print(4, '2027-03-01', { orderId: 3 }),
    print(5, '2027-04-05', { good: 8, failed: 2, wentWrong: 'came loose ' }),
    print(6, '2027-12-02'),
    print(7, '2027-12-04'),
    print(8, '2027-12-14'),
  ],
  payments: [
    payment(1, 1, '2027-03-01', 100_000),
    payment(2, 2, '2027-01-31', 30_000),
    payment(3, 3, '2027-02-10', 20_000),
    payment(4, 3, '2027-03-11', 15_000, { kind: 'returned' }),
    payment(5, 2, '2027-05-01', 99_999, {
      cancelledAt: at('2027-05-02T00:00'),
      cancelReason: 'x',
    }),
  ],
  expenses: [
    expense(1, '2027-01-31', 'filament', 80_000),
    expense(2, '2027-04-01', 'tools', 30_000, { note: 'Scraper' }),
    expense(3, '2027-04-02', 'tools', 5_000, {
      cancelledAt: at('2027-04-03T00:00'),
      cancelReason: 'x',
    }),
    expense(4, '2027-04-03', 'electricity', 12_000),
  ],
  movements: [
    bought(1, '2027-03-31T16:00', 2, 15_000), // 1 April in Manila
    used(2, '2027-04-10T02:00', 300), // 3 rings at 1.50 = 4.50
    used(3, '2027-04-11T02:00', 500, {
      packPrice: null,
      packSize: null,
      currencySymbol: undefined,
    }),
  ],
};
