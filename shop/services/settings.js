import { changesOf, SETTING_DETAILS } from '../domain/changes.js';
import { calendarDate } from '../domain/dates.js';
import { done } from '../result.js';
import { check, settingsSchema } from '../validation.js';
import { record } from './history.js';

export async function getSettings(records) {
  const settings = await records.get('settings', 1);
  if (!settings) throw new Error("The shop's settings are missing");
  return settings;
}

/** Today's date where the shop is. */
export const shopToday = async (records) =>
  calendarDate(new Date(), (await getSettings(records)).timeZone);

/** Saves the given settings. A saved rate counts as checked, so its "check this" mark goes away. */
export async function saveSettings(records, input) {
  const parsed = check(settingsSchema, input);
  if (!parsed.ok) return parsed;
  const before = await getSettings(records);
  const { ratesToCheck } = before;
  await records.update('settings', 1, {
    ...parsed.data,
    ratesToCheck: ratesToCheck.filter((name) => !(name in parsed.data)),
  });
  const after = { ...before, ...parsed.data };
  const changes = changesOf(
    before,
    after,
    SETTING_DETAILS,
    before.currencySymbol,
    after.currencySymbol
  );
  if (changes.length > 0) {
    await record(records, {
      action: 'settings.changed',
      areas: ['settings'],
      changes,
    });
  }
  return done(null);
}
