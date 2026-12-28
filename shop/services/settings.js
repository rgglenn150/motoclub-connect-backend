import { calendarDate } from '../domain/dates.js';
import { done } from '../result.js';
import { check, settingsSchema } from '../validation.js';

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
  const { ratesToCheck } = await getSettings(records);
  await records.update('settings', 1, {
    ...parsed.data,
    ratesToCheck: ratesToCheck.filter((name) => !(name in parsed.data)),
  });
  return done(null);
}
