import { done, invalid, refuse } from '../result.js';
import { cancelSchema, check, expenseSchema } from '../validation.js';
import { expenseEntry, record } from './history.js';
import { getSettings, shopToday } from './settings.js';

async function keep(records, fields) {
  const { currencySymbol } = await getSettings(records);
  const expense = { ...fields, currencySymbol };
  const id = await records.insert('expenses', expense);
  await record(records, expenseEntry('expense.added', expense));
  return id;
}

export async function addExpense(records, input, today) {
  const parsed = check(expenseSchema, input);
  if (!parsed.ok) return parsed;
  if (parsed.data.spentOn > (today ?? (await shopToday(records)))) {
    return invalid({ spentOn: "Can't be in the future" });
  }
  return done({ id: await keep(records, parsed.data) });
}

/** For a new spool or supply that was "just bought". Runs in the same save, so both are kept or neither. */
export async function addBought(records, kind, note, expense, today) {
  if (!expense) return;
  const spentOn = today ?? (await shopToday(records));
  await keep(records, { spentOn, kind, amount: expense.amount, note });
}

export async function cancelExpense(records, id, input) {
  const parsed = check(cancelSchema, input);
  if (!parsed.ok) return parsed;
  const expense = await records.get('expenses', id);
  if (!expense) return refuse('not_found', 'This expense no longer exists.');
  if (expense.cancelledAt) {
    return refuse('not_allowed', 'This expense is already cancelled.');
  }
  const { reason } = parsed.data;
  await records.cancel('expenses', id, reason);
  await record(records, expenseEntry('expense.cancelled', expense, { reason }));
  return done(null);
}
