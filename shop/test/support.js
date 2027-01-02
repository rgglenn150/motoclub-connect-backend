import { randomUUID } from 'node:crypto';
import { openDatabase } from '../db.js';
import { startHistory } from '../earlier.js';
import { prepare } from '../records.js';
import * as customers from '../services/customers.js';
import * as expenses from '../services/expenses.js';
import * as orders from '../services/orders.js';
import * as payments from '../services/payments.js';
import * as prints from '../services/prints.js';
import * as quotes from '../services/quotes.js';
import * as settings from '../services/settings.js';
import * as spools from '../services/spools.js';
import * as supplies from '../services/supplies.js';

/** A temporary database on this computer. Tests refuse to run against anything else. */
export const TEST_URI =
  process.env.SHOP_TEST_MONGO_URI ?? process.env.MONGO_LOCAL_URI_TEST ?? '';
if (!['127.0.0.1', 'localhost'].includes(TEST_URI.split(/[/:?]+/)[1])) {
  throw new Error(
    'The shop tests need MONGO_LOCAL_URI_TEST on this computer, as a replica set (see shop/README.md)'
  );
}

/** An empty shop for every test, in a database of its own that is removed afterwards. */
export function temporaryDb() {
  const holder = { name: `shop_test_${randomUUID().slice(0, 8)}` };
  before(async () => {
    holder.db = openDatabase(TEST_URI, { name: holder.name });
    holder.raw = await holder.db.raw();
  });
  beforeEach(async () => {
    const { raw } = holder;
    for (const { name } of await raw.listCollections().toArray()) {
      await raw.collection(name).deleteMany({});
    }
    await prepare(raw);
    await startHistory(raw);
  });
  after(async () => {
    await holder.raw.dropDatabase();
    await holder.db.close();
  });
  holder.all = (name) => holder.raw.collection(name).find().toArray();
  return holder;
}

export function data(result) {
  if (!result.ok) {
    throw new Error(
      `${result.error}: ${result.message} ${JSON.stringify(result.fields)}`
    );
  }
  return result.data;
}

// Each call runs the way a request does: a read, or one save with its own key.
const reading =
  (read) =>
  (db, ...args) =>
    db.read((records) => read(records, ...args));
const saving =
  (save) =>
  (db, ...args) =>
    db.write({ key: randomUUID(), content: '' }, (records) =>
      save(records, ...args)
    );

export const suggestCustomers = reading(customers.suggestCustomers);
export const getSettings = reading(settings.getSettings);
export const saveSettings = saving(settings.saveSettings);
export const getSpool = reading(spools.getSpool);
export const listSpools = reading(spools.listSpools);
export const addSpool = saving(spools.addSpool);
export const editSpool = saving(spools.editSpool);
export const correctSpool = saving(spools.correctSpool);
export const archiveSpool = saving(spools.archiveSpool);
export const restoreSpool = saving(spools.restoreSpool);
export const getSupply = reading(supplies.getSupply);
export const listSupplies = reading(supplies.listSupplies);
export const addSupply = saving(supplies.addSupply);
export const editSupply = saving(supplies.editSupply);
export const buySupply = saving(supplies.buySupply);
export const recordUse = saving(supplies.recordUse);
export const correctSupply = saving(supplies.correctSupply);
export const archiveSupply = saving(supplies.archiveSupply);
export const restoreSupply = saving(supplies.restoreSupply);
export const getQuote = reading(quotes.getQuote);
export const listQuotes = reading(quotes.listQuotes);
export const saveQuote = saving(quotes.saveQuote);
export const setQuoteStatus = saving(quotes.setQuoteStatus);
export const undoQuoteDecision = saving(quotes.undoQuoteDecision);
export const deleteQuote = saving(quotes.deleteQuote);
export const getOrder = reading(orders.getOrder);
export const listOrders = reading(orders.listOrders);
export const orderOfQuote = reading(orders.orderOfQuote);
export const totalOwed = reading(orders.totalOwed);
export const createOrder = saving(orders.createOrder);
export const editOrder = saving(orders.editOrder);
export const setOrderStage = saving(orders.setOrderStage);
export const getPrint = reading(prints.getPrint);
export const listPrints = reading(prints.listPrints);
export const logPrint = saving(prints.logPrint);
export const cancelPrint = saving(prints.cancelPrint);
export const recordPayment = saving(payments.recordPayment);
export const cancelPayment = saving(payments.cancelPayment);
export const addExpense = saving(expenses.addExpense);
export const cancelExpense = saving(expenses.cancelExpense);

export const sampleSpool = {
  material: 'PLA Basic',
  color: 'Green',
  brand: null,
  price: 80_000,
  netWeight: 100_000,
  gramsLeft: 18_000,
};

/** ₱150 for 100 pieces, 64 left. */
export const sampleSupply = {
  name: 'Key ring, 25 mm',
  group: 'Keychains',
  unit: 'piece',
  packPrice: 15_000,
  packSize: 10_000,
  amountLeft: 6_400,
  lowLevel: 3_000,
  buyingLink: null,
};

export const sampleQuote = (spoolId, changes = {}) => ({
  customer: { name: 'Sample Customer', contactLink: null },
  title: 'Brick stamp',
  notes: null,
  quantity: 1,
  printMinutes: 404,
  designMinutes: 0,
  finishingMinutes: 0,
  packagingPerPiece: 0,
  filaments: [{ spoolId, gramsPerPiece: 23_806 }],
  finalPrice: null,
  rates: 'current',
  ...changes,
});

/** 003's worked example: an accepted ₱620 quote for 10 clicker keychains, with 500 g, 250 key rings and 20 switches in stock. */
export async function sampleOrder(db, changes = {}) {
  const spool = data(
    await addSpool(db, { ...sampleSpool, gramsLeft: 50_000 })
  ).id;
  const ring = data(
    await addSupply(db, { ...sampleSupply, amountLeft: 25_000 })
  ).id;
  const keySwitch = data(
    await addSupply(db, {
      ...sampleSupply,
      name: 'Switch',
      packPrice: 60_000,
      packSize: 5_000,
      amountLeft: 2_000,
    })
  ).id;
  const quote = data(
    await saveQuote(
      db,
      sampleQuote(spool, {
        title: 'Clicker keychain',
        quantity: 10,
        printMinutes: 45,
        filaments: [{ spoolId: spool, gramsPerPiece: 1_200 }],
        supplies: [
          { supplyId: ring, amountPerPiece: 100 },
          { supplyId: keySwitch, amountPerPiece: 100 },
        ],
        ...changes,
      })
    )
  ).id;
  data(await setQuoteStatus(db, quote, 'accepted'));
  const order = await orderOfQuote(db, quote);
  if (!order) throw new Error('no order');
  const stopped = {
    requestKey: 'stopped',
    orderId: order.id,
    title: null,
    printedOn: '2026-12-27',
    good: 0,
    failed: 10,
    printMinutes: 180,
    wentWrong: 'Came off the plate',
    filaments: [{ spoolId: spool, grams: 5_000 }],
    supplies: [],
    countIsWrong: false,
  };
  const finished = {
    ...stopped,
    requestKey: 'finished',
    good: 10,
    failed: 0,
    printMinutes: 450,
    wentWrong: null,
    filaments: [{ spoolId: spool, grams: 12_000 }],
    supplies: [
      { supplyId: ring, amount: 1_000 },
      { supplyId: keySwitch, amount: 1_000 },
    ],
  };
  return { spool, ring, keySwitch, quote, order: order.id, stopped, finished };
}
