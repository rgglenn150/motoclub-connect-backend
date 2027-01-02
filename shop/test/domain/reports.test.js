import { ORDER_DETAILS, changesOf } from '../../domain/changes.js';
import { EXPENSE_KINDS, lowersProfit } from '../../domain/expenses.js';
import {
  expensesReport,
  filamentReport,
  monthToShow,
  ordersReport,
  overviewReport,
  printsReport,
  stageDates,
} from '../../domain/reports.js';
import { each, expect } from '../expect.js';
import * as made from '../year.js';

const { year, empty, MONTHS } = made;
const byMonth = (report, shop, pick) =>
  Object.fromEntries(
    MONTHS.map((month) => [month.slice(5), pick(report(shop, month))]).filter(
      ([, value]) => value !== 0
    )
  );
const sum = (parts) => parts.reduce((total, p) => total + p.amount, 0);

describe('what counts, over a year worked out by hand (009 SC-001)', () => {
  it('money in: received minus returned, on the day of the payment', () => {
    expect(byMonth(overviewReport, year, (r) => r.in.total)).toEqual({
      '01': 30_000,
      '02': 20_000,
      '03': 85_000, // 1,000.00 received, 150.00 given back
    });
  });
  it('money out: expenses and supplies bought', () => {
    expect(byMonth(overviewReport, year, (r) => r.out.total)).toEqual({
      '01': 80_000,
      '04': 72_000, // tools 300.00, electricity 120.00, 2 packs at 150.00
    });
  });
  it('profit: in the month of delivery, also after moving an order back', () => {
    expect(byMonth(overviewReport, year, (r) => r.profit.total)).toEqual({
      // Order 1: 1,000 − 2 prints at 40 − packaging 10 − time 90 = 820.00
      // Order 2: 1,000 − no prints − 10 − 90 = 900.00
      '02': 172_000,
      // Cancelled: kept 200 − 150 = 50.00, minus its print of 40.00
      '03': 1_000,
      // Print 40.00, 3 rings 4.50, tools 300.00. Filament and electricity don't lower it
      '04': -34_450,
      // Three prints without an order
      12: -12_000,
    });
  });
  it('every total is the sum of its parts (FR-004)', () => {
    for (const month of MONTHS) {
      const report = overviewReport(year, month);
      for (const name of ['in', 'out', 'profit', 'owed']) {
        expect([month, name, report[name].total]).toEqual([
          month,
          name,
          sum(report[name].parts),
        ]);
      }
      const { total, list } = expensesReport(year, month);
      expect(total).toBe(sum(list.filter((e) => !e.cancelledAt)));
      expect(total).toBe(report.out.total);
    }
  });
  it('the pay for the time, and orders without prints, are told apart', () => {
    expect(overviewReport(year, '2027-02')).toMatchObject({
      timePay: 18_000,
      ordersWithoutPrints: 1,
      before: { in: 30_000, out: 80_000, profit: 0 },
    });
  });
  it('owed: what was open at the end of the month', () => {
    // Order 1 owes 1,000 until March. Order 2 owes 700 from 31 January on.
    // Order 3 is 500, paid 200 in February, cancelled in March. Order 4 is from July.
    expect(byMonth(overviewReport, year, (r) => r.owed.total)).toEqual({
      '01': 220_000,
      '02': 200_000,
      '03': 70_000,
      '04': 70_000,
      '05': 70_000,
      '06': 70_000,
      '07': 170_000,
      '08': 170_000,
      '09': 170_000,
      10: 170_000,
      11: 170_000,
      12: 170_000,
    });
  });
});

describe('which expenses lower the profit', () => {
  it('only those not already in the cost of a print or order', () => {
    expect(Object.keys(EXPENSE_KINDS).filter(lowersProfit)).toEqual([
      'tools',
      'shipping',
      'fees',
      'other',
    ]);
  });
});

describe('expenses', () => {
  it('lists cancelled ones too, and adds up by kind', () => {
    const { byKind, list, total } = expensesReport(year, '2027-04');
    expect(total).toBe(72_000);
    expect(byKind).toEqual([
      { kind: 'bought', amount: 30_000 },
      { kind: 'tools', amount: 30_000 },
      { kind: 'electricity', amount: 12_000 },
    ]);
    expect(list.map((e) => [e.kind, e.day, e.amount])).toEqual([
      ['electricity', '2027-04-03', 12_000],
      ['tools', '2027-04-02', 5_000],
      ['tools', '2027-04-01', 30_000],
      ['bought', '2027-04-01', 30_000],
    ]);
  });
});

describe('orders', () => {
  it('compares quoted and real profit', () => {
    const report = ordersReport(year, '2027-02');
    expect(report.delivered).toMatchObject([
      { id: 2, quoted: 60_000, real: 90_000, hasPrints: false },
      { id: 1, quoted: 60_000, real: 82_000, hasPrints: true },
    ]);
    expect(report.trend).toEqual([
      { month: '2027-01', quoted: 0, real: 0 },
      { month: '2027-02', quoted: 120_000, real: 172_000 },
    ]);
  });
  it('puts the same title together in best sellers', () => {
    expect(ordersReport(year, '2027-02').bestSellers).toMatchObject([
      { pieces: 6, orders: 2 },
    ]);
  });
  it('counts decided quotes by the day in the shop', () => {
    const count = (month) => {
      const { accepted, decided } = ordersReport(year, month);
      return [accepted, decided];
    };
    expect(count('2027-01')).toEqual([3, 4]);
    expect(count('2027-06')).toEqual([0, 0]);
    expect(count('2027-07')).toEqual([1, 1]);
  });
  it('takes the last time an order was delivered', () => {
    const dates = stageDates(year);
    expect([dates.get(1), dates.get(2), dates.get(3)]).toEqual([
      '2027-02-01',
      '2027-02-28',
      '2027-03-10',
    ]);
  });
  it('lists an order without a known date apart, in no month', () => {
    const shop = { ...year, events: [] };
    expect(byMonth(overviewReport, shop, (r) => r.profit.total)).toEqual({
      '04': -34_450,
      12: -12_000,
    });
    expect(
      overviewReport(shop, '2027-02').deliveredWithoutDate.map((o) => o.id)
    ).toEqual([1, 2]);
  });
  it("finds the history's own words for every stage", () => {
    const words = ['todo', 'ready', 'delivered', 'cancelled'].map(
      (stage) => changesOf({}, { stage }, ORDER_DETAILS)[0]
    );
    expect(words.map(({ label, to }) => [label, to])).toEqual([
      ['Stage', 'To do'],
      ['Stage', 'Ready'],
      ['Stage', 'Delivered'],
      ['Stage', 'Cancelled'],
    ]);
  });
});

describe('prints', () => {
  it('8 good and 2 failed is 20%, with a fifth of the cost', () => {
    expect(printsReport(year, '2027-04')).toMatchObject({
      good: 8,
      failed: 2,
      failureBp: 2_000,
      minutes: 60,
      failureCost: 800,
      prints: [{ id: 5, failureCost: 800 }],
    });
  });
  it('puts the same reason together, and skips cancelled prints', () => {
    const shop = {
      ...year,
      prints: year.prints.map((p) => ({ ...p, printedOn: '2027-04-05' })),
    };
    const report = printsReport(shop, '2027-04');
    expect(report.wentWrong).toEqual([
      { reason: 'came loose', times: 2, pieces: 3 },
    ]);
    expect(report.prints).toHaveLength(7);
  });
  const costs = {
    filamentCost: 100,
    electricityCost: 0,
    wearCost: 1,
    suppliesCost: 50,
    totalCost: 151,
  };
  each([
    // 101 × 1 ÷ 2 = 50.5, halves up. The supplies were added to the good one
    [1, 1, 51],
    // 101 ÷ 3 = 33.67
    [2, 1, 34],
    // Nothing was good, so its supplies are lost too
    [0, 3, 151],
    [4, 0, 0],
  ])('what failures cost (good, failed, cost)', (good, failed, cost) => {
    const prints = [made.print(1, '2027-04-01', { ...costs, good, failed })];
    expect(printsReport({ ...empty, prints }, '2027-04').failureCost).toBe(
      cost
    );
  });
  it('has no failure rate without prints', () => {
    expect(printsReport(year, '2027-07')).toMatchObject({
      failureBp: null,
      prints: [],
    });
  });
});

describe('filament', () => {
  it('adds up to the prints, by spool', () => {
    expect(filamentReport(year, '2027-04')).toMatchObject({
      grams: 3_750,
      cost: 3_000,
      failedGrams: 750,
      spools: [{ id: 1, label: 'PLA, Green', grams: 3_750, cost: 3_000 }],
    });
  });
  const lasts = (changes) =>
    filamentReport({ ...year, ...changes }, '2027-04').spools[0].daysLeft;
  it('estimates how long a spool lasts from the last 30 days', () => {
    // 112.5 g in 30 days; 500 g left ÷ 3.75 g a day = 133.3
    expect(lasts({})).toBe(133);
  });
  it('uses fewer days for a newer spool', () => {
    // Added 2 December: 14 days. 500 × 14 ÷ 112.5 = 62.2
    const spools = [
      { ...year.spools[0], createdAt: new Date('2027-12-02T02:00Z') },
    ];
    expect(lasts({ spools })).toBe(62);
  });
  it('says nothing with fewer than 3 days of use, or for an archived spool', () => {
    expect(lasts({ prints: year.prints.slice(0, -1) })).toBeNull();
    const sameDay = year.prints.map((p) =>
      p.id === 8 ? { ...p, printedOn: '2027-12-04' } : p
    );
    expect(lasts({ prints: sameDay })).toBeNull();
    const archived = { ...year.spools[0], archivedAt: new Date() };
    expect(lasts({ spools: [archived] })).toBeNull();
  });
});

describe('another currency', () => {
  it('is left out of every sum and counted', () => {
    const shop = { ...year, symbol: '$' };
    for (const month of MONTHS) {
      const report = overviewReport(shop, month);
      expect([
        report.in.total,
        report.out.total,
        report.profit.total,
        report.owed.total,
      ]).toEqual([0, 0, 0, 0]);
    }
    // In 12 months: 4 payments, 3 expenses, 1 purchase, 1 use, 4 prints without an order, 4 orders
    expect(overviewReport(shop, '2027-12').otherCurrency).toBe(17);
    expect(overviewReport(year, '2027-12').otherCurrency).toBe(0);
    expect(printsReport(shop, '2027-04')).toMatchObject({
      good: 8,
      failureCost: 0,
      otherCurrency: 4,
    });
  });
});

describe('months', () => {
  each([
    ['2027-03', '2027-03'],
    ['2028-01', '2027-12'],
    ['2027-13', '2027-12'],
    ['x', '2027-12'],
    [undefined, '2027-12'],
    [['2027-03'], '2027-12'],
  ])('shows', (asked, shown) => {
    expect(monthToShow(asked, '2027-12-15')).toBe(shown);
  });
  it('has up to 12 in the trend, from the first month with a record', () => {
    const months = (shop, month) =>
      overviewReport(shop, month).trend.map((t) => t.month);
    expect(months(year, '2027-12')).toEqual(MONTHS);
    expect(months(year, '2027-02')).toEqual(['2027-01', '2027-02']);
    expect(months({ ...year, today: '2028-02-01' }, '2028-02')).toHaveLength(
      12
    );
    expect(months(empty, '2027-12')).toEqual(['2027-12']);
  });
  it('marks the current one, and has nothing before the first', () => {
    expect(overviewReport(year, '2027-12').current).toBe(true);
    expect(overviewReport(year, '2027-01')).toMatchObject({
      current: false,
      first: '2027-01',
      before: null,
    });
  });
});
