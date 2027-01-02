import { EXPENSE_KINDS } from './domain/expenses.js';
import { ORDER_STAGES } from './domain/orders.js';
import { QUOTE_STATUSES } from './domain/quote-status.js';

/**
 * Every kind of record: the shape the database accepts, and what may happen to it.
 * Amounts are whole numbers (domain/units.js). The database refuses anything else.
 */
const whole = (minimum) => ({
  bsonType: ['int', 'long', 'double'],
  multipleOf: 1,
  ...(minimum !== undefined && { minimum }),
});
const text = { bsonType: 'string', minLength: 1 };
const time = { bsonType: 'date' };
const day = { bsonType: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const orNull = (type) => ({
  ...type,
  bsonType: [type.bsonType, 'null'].flat(),
});
const oneOf = (...values) => ({ enum: values });
const object = (fields, optional = {}) => ({
  bsonType: 'object',
  required: Object.keys(fields),
  properties: { ...fields, ...optional },
  additionalProperties: false,
});
const list = (fields, minItems = 0) => ({
  bsonType: 'array',
  minItems,
  items: object(fields),
});

const amounts = (...names) =>
  Object.fromEntries(names.map((name) => [name, whole(0)]));
const rates = {
  ...amounts('electricityPerKwh', 'printerWatts', 'wearPerHour'),
  ...amounts('failureBp', 'markupBp', 'timePerHour', 'minimumPrice'),
  roundingStep: whole(1),
};
const usedSpool = {
  spoolId: whole(1),
  spoolLabel: text,
  spoolPrice: whole(0),
  spoolNetWeight: whole(1),
  cost: whole(0),
};
const unit = oneOf('piece', 'meter');
const usedSupply = {
  supplyId: whole(1),
  name: text,
  unit,
  packPrice: whole(0),
  packSize: whole(1),
  cost: whole(0),
};
const cancelled = { cancelledAt: orNull(time), cancelReason: orNull(text) };
const cancelledTogether = {
  $eq: [{ $eq: ['$cancelledAt', null] }, { $eq: ['$cancelReason', null] }],
};
/** Absent on everything the owner adds, so older records and backup files stay valid. */
const addedBy = { addedBy: oneOf('chat') };
const hasReason = { $ne: ['$reason', null] };

/** The parts of the shop the history can be narrowed to. */
export const AREAS = [
  'quotes',
  'orders',
  'prints',
  'payments',
  'filament',
  'supplies',
  'expenses',
  'settings',
];
const ACTIONS = {
  quote: 'added edited sent accepted declined undone deleted',
  order: 'created stage cancelled reopened edited',
  print: 'logged cancelled',
  payment: 'received returned cancelled',
  spool: 'added edited corrected archived restored',
  supply: 'added edited bought used counted archived restored',
  expense: 'added cancelled',
  settings: 'changed',
  key: 'made ended',
  backup: 'restored',
  history: 'began',
};
const actions = Object.entries(ACTIONS).flatMap(([about, done]) =>
  done.split(' ').map((what) => `${about}.${what}`)
);

export const COLLECTIONS = {
  settings: {
    fields: {
      shopName: text,
      currencySymbol: text,
      timeZone: text,
      printerName: text,
      ...rates,
      ...amounts('packagingPerPiece', 'lowStockLevel'),
      ratesToCheck: { bsonType: 'array', items: text },
    },
    can: ['update'],
  },
  customers: {
    fields: { name: text, contactLink: orNull(text), createdAt: time },
    can: [],
  },
  spools: {
    fields: {
      material: text,
      color: text,
      brand: orNull(text),
      price: whole(0),
      netWeight: whole(1),
      archivedAt: orNull(time),
      createdAt: time,
    },
    optional: { colorHex: orNull(text) },
    defaults: { archivedAt: null },
    can: ['update'],
  },
  stock_movements: {
    fields: {
      spoolId: whole(1),
      kind: oneOf('opening', 'print', 'correction'),
      change: whole(),
      reason: orNull(text),
      printId: orNull(whole(1)),
      createdAt: time,
    },
    rule: {
      $and: [
        { $ne: ['$change', 0] },
        { $or: [{ $eq: ['$kind', 'opening'] }, hasReason] },
      ],
    },
    defaults: { reason: null, printId: null },
    can: [],
    indexes: [
      { key: { spoolId: 1 } },
      { key: { printId: 1 } },
      {
        key: { spoolId: 1, kind: 1 },
        unique: true,
        partialFilterExpression: { kind: 'opening' },
      },
    ],
  },
  supplies: {
    fields: {
      name: text,
      group: orNull(text),
      unit,
      packPrice: whole(0),
      packSize: whole(1),
      lowLevel: orNull(whole(0)),
      buyingLink: orNull(text),
      archivedAt: orNull(time),
      createdAt: time,
    },
    defaults: { archivedAt: null },
    can: ['update'],
  },
  supply_movements: {
    fields: {
      supplyId: whole(1),
      kind: oneOf('opening', 'purchase', 'used', 'correction'),
      change: whole(),
      reason: orNull(text),
      packs: orNull(whole(1)),
      packSize: orNull(whole(1)),
      packPrice: orNull(whole(0)),
      printId: orNull(whole(1)),
      createdAt: time,
    },
    rule: {
      $switch: {
        branches: [
          {
            case: { $eq: ['$kind', 'used'] },
            then: { $and: [{ $lt: ['$change', 0] }, hasReason] },
          },
          {
            case: { $eq: ['$kind', 'correction'] },
            then: { $and: [{ $ne: ['$change', 0] }, hasReason] },
          },
          {
            case: { $eq: ['$kind', 'purchase'] },
            then: {
              $and: [
                { $gt: ['$change', 0] },
                { $ne: ['$packPrice', null] },
                { $eq: [{ $multiply: ['$packs', '$packSize'] }, '$change'] },
              ],
            },
          },
        ],
        default: { $gt: ['$change', 0] },
      },
    },
    // Of what was bought or used by hand, since the reports (spec 009)
    optional: { currencySymbol: text },
    defaults: {
      reason: null,
      packs: null,
      packSize: null,
      packPrice: null,
      printId: null,
    },
    can: [],
    indexes: [
      { key: { supplyId: 1 } },
      { key: { printId: 1 } },
      {
        key: { supplyId: 1, kind: 1 },
        unique: true,
        partialFilterExpression: { kind: 'opening' },
      },
    ],
  },
  quotes: {
    fields: {
      customerId: whole(1),
      title: text,
      notes: orNull(text),
      status: oneOf(...QUOTE_STATUSES),
      quantity: whole(1),
      printMinutes: whole(1),
      ...amounts('designMinutes', 'finishingMinutes', 'packagingPerPiece'),
      // Copied when saved
      currencySymbol: text,
      ...rates,
      ...amounts('filamentCost', 'electricityCost', 'wearCost', 'failureCost'),
      ...amounts('suppliesCost', 'packagingCost', 'productionCost', 'timeCost'),
      ...amounts('totalCost', 'beforeRounding', 'suggestedPrice', 'finalPrice'),
      minimumUsed: { bsonType: 'bool' },
      filaments: list({ ...usedSpool, gramsPerPiece: whole(1) }, 1),
      supplies: list({ ...usedSupply, amountPerPiece: whole(1) }),
      createdAt: time,
      updatedAt: time,
      sentAt: orNull(time),
      decidedAt: orNull(time),
    },
    optional: addedBy,
    defaults: { status: 'draft', sentAt: null, decidedAt: null },
    can: ['update', 'remove'],
  },
  orders: {
    fields: {
      quoteId: whole(1),
      stage: oneOf(...ORDER_STAGES),
      dueDate: orNull(day),
      notes: orNull(text),
      createdAt: time,
    },
    defaults: { stage: 'todo', dueDate: null, notes: null },
    can: ['update', 'remove'],
    indexes: [{ key: { quoteId: 1 }, unique: true }],
  },
  prints: {
    fields: {
      // Empty for test prints and gifts
      orderId: orNull(whole(1)),
      title: text,
      printedOn: day,
      ...amounts('good', 'failed'),
      printMinutes: whole(1),
      wentWrong: orNull(text),
      // Copied when logged
      ...amounts('electricityPerKwh', 'printerWatts', 'wearPerHour'),
      currencySymbol: text,
      ...amounts('filamentCost', 'electricityCost', 'wearCost', 'suppliesCost'),
      totalCost: whole(0),
      filaments: list({ ...usedSpool, grams: whole(1) }, 1),
      supplies: list({ ...usedSupply, amount: whole(1) }),
      requestKey: text,
      ...cancelled,
      createdAt: time,
    },
    rule: {
      $and: [
        { $gt: [{ $add: ['$good', '$failed'] }, 0] },
        {
          $eq: [
            '$totalCost',
            {
              $add: [
                '$filamentCost',
                '$electricityCost',
                '$wearCost',
                '$suppliesCost',
              ],
            },
          ],
        },
        cancelledTogether,
      ],
    },
    optional: addedBy,
    defaults: { cancelledAt: null, cancelReason: null },
    can: ['cancel'],
    indexes: [
      { key: { orderId: 1 } },
      { key: { requestKey: 1 }, unique: true },
    ],
  },
  payments: {
    fields: {
      orderId: whole(1),
      kind: oneOf('received', 'returned'),
      amount: whole(1),
      paidOn: day,
      method: orNull(text),
      requestKey: text,
      ...cancelled,
      createdAt: time,
    },
    rule: cancelledTogether,
    defaults: { cancelledAt: null, cancelReason: null },
    can: ['cancel'],
    indexes: [
      { key: { orderId: 1 } },
      { key: { requestKey: 1 }, unique: true },
    ],
  },
  /** What the owner spent apart from supplies bought (Weeboo-3D-App spec 009). */
  expenses: {
    fields: {
      spentOn: day,
      kind: oneOf(...Object.keys(EXPENSE_KINDS)),
      amount: whole(1),
      currencySymbol: text,
      note: orNull(text),
      ...cancelled,
      createdAt: time,
    },
    rule: cancelledTogether,
    defaults: { cancelledAt: null, cancelReason: null },
    can: ['cancel'],
  },
  /** The history (Weeboo-3D-App spec 007). It describes what happened; the records above stay the source. */
  events: {
    fields: {
      action: oneOf(...actions),
      areas: { bsonType: 'array', minItems: 1, items: oneOf(...AREAS) },
      records: list({
        kind: oneOf('quotes', 'orders', 'prints', 'spools', 'supplies'),
        id: whole(1),
      }),
      name: orNull(text),
      amount: orNull(text),
      day: orNull(day),
      reason: orNull(text),
      lines: list({
        kind: oneOf('spools', 'supplies'),
        id: whole(1),
        name: text,
        unit: oneOf('gram', 'piece', 'meter'),
        change: whole(),
        corrected: { bsonType: 'bool' },
      }),
      changes: list({ label: text, from: orNull(text), to: orNull(text) }),
      earlier: { bsonType: 'bool' },
      createdAt: time,
    },
    optional: addedBy,
    can: [],
    indexes: [
      { key: { createdAt: -1, _id: -1 } },
      { key: { areas: 1, createdAt: -1, _id: -1 } },
      { key: { action: 1 } },
    ],
  },
};

const validatorOf = ({ fields, optional, rule }) => {
  const shape = {
    $jsonSchema: object({ _id: whole(1), ...fields }, optional),
  };
  return rule ? { $and: [shape, { $expr: rule }] } : shape;
};

/** Starting values from 001 FR-004. The guesses are listed in ratesToCheck. */
const STARTING_SETTINGS = {
  shopName: 'My 3D Print Shop',
  currencySymbol: '₱',
  timeZone: 'Asia/Manila',
  printerName: 'P1S',
  electricityPerKwh: 1_700,
  printerWatts: 130,
  wearPerHour: 600,
  failureBp: 1_000,
  markupBp: 10_000,
  timePerHour: 15_000,
  minimumPrice: 10_000,
  roundingStep: 1_000,
  packagingPerPiece: 0,
  lowStockLevel: 20_000,
  ratesToCheck: [
    'printerWatts',
    'wearPerHour',
    'failureBp',
    'timePerHour',
    'minimumPrice',
  ],
};

/** Safe to run at every start, also by two versions at once while publishing. */
export async function prepare(db) {
  const existing = new Map(
    (await db.listCollections().toArray()).map((c) => [c.name, c.options])
  );
  for (const [name, kind] of Object.entries(COLLECTIONS)) {
    const validator = validatorOf(kind);
    if (!existing.has(name)) {
      await db.createCollection(name, { validator }).catch((error) => {
        if (error.codeName !== 'NamespaceExists') throw error;
      });
    } else if (
      JSON.stringify(existing.get(name).validator) !== JSON.stringify(validator)
    ) {
      await db.command({ collMod: name, validator });
    }
    if (kind.indexes) await db.collection(name).createIndexes(kind.indexes);
  }
  await db
    .collection('requests')
    .createIndex({ at: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });
  await db
    .collection('settings')
    .updateOne(
      { _id: 1 },
      { $setOnInsert: STARTING_SETTINGS },
      { upsert: true }
    );
  await db
    .collection('turn')
    .updateOne({ _id: 1 }, { $setOnInsert: { number: 0 } }, { upsert: true });
}

const fromStored = ({ _id, ...fields }) => ({ id: _id, ...fields });

/**
 * The only way the shop reads or changes its records, always inside one transaction.
 * MongoDB can't protect old records itself, so what `can` doesn't allow has no function here:
 * movements are only added, and prints, payments and expenses are only cancelled, once (constitution VII).
 */
export function recordsIn(db, session) {
  const allow = (action, name) => {
    if (!COLLECTIONS[name]?.can.includes(action)) {
      throw new Error(`${name} records can't be changed this way (${action})`);
    }
    return db.collection(name);
  };
  return Object.freeze({
    async get(name, id) {
      const found = await db.collection(name).findOne({ _id: id }, { session });
      return found && fromStored(found);
    },
    /** Without a limit, all that match. `only` names the fields to read, for reading many at once. */
    async find(name, filter = {}, sort = { _id: 1 }, limit = 0, only = []) {
      const found = await db
        .collection(name)
        .find(filter, {
          session,
          sort,
          limit,
          projection: Object.fromEntries(only.map((field) => [field, 1])),
        })
        .toArray();
      return found.map(fromStored);
    },
    /** Adds up `amount` per `by`, for all records that match. */
    async sums(name, by, amount, filter = {}) {
      const rows = await db
        .collection(name)
        .aggregate(
          [
            { $match: filter },
            { $group: { _id: `$${by}`, sum: { $sum: amount } } },
          ],
          { session }
        )
        .toArray();
      return new Map(rows.map((row) => [row._id, row.sum]));
    },
    /** Numbers count up and are never used again, not even after a deletion. */
    async insert(name, fields) {
      if (!COLLECTIONS[name] || 'id' in fields || '_id' in fields) {
        throw new Error('New records get their number here');
      }
      const { last } = await db
        .collection('counters')
        .findOneAndUpdate(
          { _id: name },
          { $inc: { last: 1 } },
          { session, upsert: true, returnDocument: 'after' }
        );
      await db.collection(name).insertOne(
        {
          _id: last,
          createdAt: new Date(),
          ...COLLECTIONS[name].defaults,
          ...fields,
        },
        { session }
      );
      return last;
    },
    /** True when the record exists. */
    async update(name, id, changes) {
      const result = await allow('update', name).updateOne(
        { _id: id },
        { $set: changes },
        { session }
      );
      return result.matchedCount === 1;
    },
    async remove(name, id) {
      await allow('remove', name).deleteOne({ _id: id }, { session });
    },
    async cancel(name, id, reason) {
      const result = await allow('cancel', name).updateOne(
        { _id: id, cancelledAt: null },
        { $set: { cancelledAt: new Date(), cancelReason: reason } },
        { session }
      );
      if (result.matchedCount !== 1) {
        throw new Error(`${name} records can only be cancelled once`);
      }
    },
  });
}
