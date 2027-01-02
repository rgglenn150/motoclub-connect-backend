import { z } from 'zod';
import { isCalendarDate } from './domain/dates.js';
import { EXPENSE_KINDS } from './domain/expenses.js';
import { ORDER_STAGES } from './domain/orders.js';
import { QUOTE_STATUSES } from './domain/quote-status.js';
import { invalid } from './result.js';

// Upper limits only catch slips and keep every result exact; no real shop reaches them.
const MAX_MONEY = 1_000_000_000; // 10 million
const MAX_WEIGHT = 10_000_000; // 100 kg
const MAX_AMOUNT = 100_000_000; // 1 million pieces or meters
const MAX_TIME = 600_000; // 10,000 hours

const whole = (
  min,
  max,
  tooSmall = "Can't be below zero",
  tooLarge = 'That number is too large'
) =>
  z
    .number({ error: 'Enter a number' })
    .int('Enter a number')
    .min(min, tooSmall)
    .max(max, tooLarge);
const text = (max, missing) =>
  z
    .string({ error: missing })
    .trim()
    .min(1, missing)
    .max(max, `Use at most ${max} characters`);
const optionalText = (max) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters`)
    .nullish()
    .transform((value) => value || null);

const money = whole(0, MAX_MONEY);
export const idSchema = z.number().int().positive();

export const settingsSchema = z
  .strictObject({
    shopName: text(80, "Enter your shop's name"),
    currencySymbol: text(4, 'Enter a currency symbol'),
    electricityPerKwh: money,
    printerWatts: whole(0, 5_000, undefined, "Can't be more than 5 kW"),
    wearPerHour: money,
    failureBp: whole(0, 10_000, undefined, "Can't be more than 100%"),
    markupBp: whole(0, 100_000, undefined, "Can't be more than 1,000%"),
    timePerHour: money,
    minimumPrice: money,
    roundingStep: whole(1, MAX_MONEY, 'Enter at least 0.01'),
    packagingPerPiece: money,
    lowStockLevel: whole(0, MAX_WEIGHT),
  })
  .partial();

export const spoolDetailsSchema = z.object({
  material: text(60, 'Enter the material, for example PLA Basic'),
  color: text(60, 'Enter the color'),
  colorHex: optionalText(7).refine(
    (value) => value === null || /^#[0-9a-fA-F]{6}$/.test(value),
    'Use a color from the picker, for example #22c55e'
  ),
  brand: optionalText(60),
  price: money,
  netWeight: whole(1, MAX_WEIGHT, 'Enter more than 0 g'),
});

/** "I just bought this": its price is added as an expense too. */
const expense = z
  .strictObject({ amount: whole(1, MAX_MONEY, 'Enter more than 0') })
  .nullish();

export const newSpoolSchema = spoolDetailsSchema.extend({
  expense,
  gramsLeft: whole(0, MAX_WEIGHT).nullish(),
});

export const correctionSchema = z.object({
  gramsLeft: whole(0, MAX_WEIGHT),
  reason: text(200, 'Say why, for example: weighed the spool'),
});

const webLink = optionalText(500).refine(
  (value) =>
    value === null ||
    (URL.canParse(value) &&
      ['http:', 'https:'].includes(new URL(value).protocol)),
  'Use a full link that starts with https://'
);

/** Hundredths of a piece or meter. Whether pieces are whole is checked once the unit is known. */
const amount = (min, tooSmall) => whole(min, MAX_AMOUNT, tooSmall);
const reason = (example) => text(200, `Say why, for example: ${example}`);

// Strict, so an attempt to change the unit is refused instead of ignored.
export const supplyDetailsSchema = z.strictObject({
  name: text(80, 'Enter a name, for example Key ring'),
  group: optionalText(40),
  packPrice: money,
  packSize: amount(1, 'Enter more than 0'),
  lowLevel: amount(0)
    .nullish()
    .transform((value) => value ?? null),
  buyingLink: webLink,
});

export const newSupplySchema = supplyDetailsSchema.extend({
  expense,
  unit: z.enum(['piece', 'meter']),
  amountLeft: amount(0).nullish(),
});

export const supplyPurchaseSchema = z.object({
  packs: whole(1, 10_000, 'Enter at least 1'),
  packSize: amount(1, 'Enter more than 0'),
  packPrice: money,
});

export const supplyUseSchema = z.object({
  amount: amount(1, 'Enter more than 0'),
  reason: reason('order for a friend'),
});

export const supplyCountSchema = z.object({
  amountLeft: amount(0),
  reason: reason('counted them'),
});

export const quoteSchema = z.object({
  id: idSchema.nullish(),
  customer: z.union([
    z.strictObject({ id: idSchema }),
    z.strictObject({
      name: text(120, "Enter the customer's name"),
      contactLink: webLink,
    }),
  ]),
  title: text(120, 'Enter a title'),
  notes: optionalText(2_000),
  quantity: whole(1, 10_000, 'Enter at least 1'),
  printMinutes: whole(1, MAX_TIME, 'Enter the print time'),
  designMinutes: whole(0, MAX_TIME),
  finishingMinutes: whole(0, MAX_TIME),
  packagingPerPiece: money,
  filaments: z
    .array(
      z.object({
        spoolId: whole(1, Number.MAX_SAFE_INTEGER, 'Pick a spool'),
        gramsPerPiece: whole(1, MAX_WEIGHT, 'Enter more than 0 g'),
      })
    )
    .min(1, 'Add at least one filament')
    .max(50, 'That is too many filaments'),
  supplies: z
    .array(
      z.object({
        supplyId: whole(1, Number.MAX_SAFE_INTEGER, 'Pick a supply'),
        amountPerPiece: amount(1, 'Enter more than 0'),
      })
    )
    .max(50, 'That is too many supplies')
    .default([]),
  /** Null means "use the suggested price". */
  finalPrice: money.nullable(),
  rates: z.enum(['keep', 'current']),
});

/** A quote without its customer, to calculate it before anything is saved. */
export const priceSchema = quoteSchema.omit({
  id: true,
  customer: true,
  rates: true,
});
/** A draft from Claude. It can only name a customer, not pick a number. */
export const draftSchema = priceSchema.extend({
  customer: z
    .strictObject({ name: text(120, "Enter the customer's name") })
    .nullish(),
  /** What the owner agreed to, and which version of the draft they saw. */
  shownPrice: money,
  seenAt: z.iso.datetime().nullish(),
});

export const statusSchema = z.enum(QUOTE_STATUSES);

const day = z
  .string({ error: 'Pick a date' })
  .refine(isCalendarDate, 'Pick a date');
/** Made once per open form, so sending it twice records one thing. */
const requestKey = z.string().min(1).max(100);

export const orderDetailsSchema = z.object({
  dueDate: day.nullable(),
  notes: optionalText(2_000),
});
export const stageSchema = z.enum(ORDER_STAGES);

export const cancelSchema = z.object({ reason: reason('logged by mistake') });

export const printSchema = z
  .object({
    requestKey,
    orderId: idSchema.nullable(),
    /** Only for a print without an order. */
    title: optionalText(120),
    printedOn: day,
    good: whole(0, 10_000),
    failed: whole(0, 10_000),
    printMinutes: whole(1, MAX_TIME, 'Enter the print time'),
    wentWrong: optionalText(200),
    filaments: z
      .array(
        z.object({
          spoolId: whole(1, Number.MAX_SAFE_INTEGER, 'Pick a spool'),
          grams: whole(1, MAX_WEIGHT, 'Enter more than 0 g'),
        })
      )
      .min(1, 'Add at least one filament')
      .max(50, 'That is too many filaments'),
    supplies: z
      .array(
        z.object({
          supplyId: whole(1, Number.MAX_SAFE_INTEGER, 'Pick a supply'),
          amount: amount(1, 'Enter more than 0'),
        })
      )
      .max(50, 'That is too many supplies'),
    countIsWrong: z.boolean(),
  })
  .refine((print) => print.good + print.failed > 0, {
    path: ['good'],
    message: 'Enter at least one good or failed piece',
  });

export const paymentSchema = z.object({
  requestKey,
  orderId: idSchema,
  kind: z.enum(['received', 'returned']),
  amount: whole(1, MAX_MONEY, 'Enter more than 0'),
  paidOn: day,
  method: optionalText(40),
});

export const expenseSchema = z.object({
  spentOn: day,
  kind: z.enum(Object.keys(EXPENSE_KINDS), { error: 'Pick what it was for' }),
  amount: whole(1, MAX_MONEY, 'Enter more than 0'),
  note: optionalText(200),
});

export function check(schema, input) {
  const parsed = schema.safeParse(input);
  if (parsed.success) return { ok: true, data: parsed.data };
  const fields = {};
  const add = (issues, base) => {
    for (const issue of issues) {
      const path = [...base, ...issue.path];
      // For "a saved customer or a new one", report on the new one's fields.
      if (issue.code === 'invalid_union' && issue.errors.length > 0)
        add(issue.errors.at(-1) ?? [], path);
      else fields[path.join('.') || 'form'] ??= issue.message;
    }
  };
  add(parsed.error.issues, []);
  return invalid(fields);
}
