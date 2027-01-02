/** Times are stored in UTC and shown in the shop's own time zone. */
export const formatDate = (date, timeZone) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);

export const formatDateTime = (date, timeZone) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);

export const quoteNumber = (id) => `Q-${String(id).padStart(4, '0')}`;
export const orderNumber = (id) => `O-${String(id).padStart(4, '0')}`;

/** Gives the day of a time where the shop is. Made once for many times, because making it is slow. */
export function dayIn(timeZone) {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return (date) => format.format(date);
}
/** Due dates, print dates and payment dates are plain days such as "2026-12-27", because the owner thinks in days. */
export const calendarDate = (date, timeZone) => dayIn(timeZone)(date);

/** The day some days later, or earlier when negative. */
export function addDays(day, days) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
export const daysBetween = (from, to) =>
  (Date.parse(to) - Date.parse(from)) / (24 * 60 * 60 * 1000);

/* Months are text such as "2026-12". Like days, they compare correctly as text. */
export const monthOf = (day) => day.slice(0, 7);
export function addMonths(month, months) {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 7);
}
export const isMonth = (text) =>
  typeof text === 'string' && isCalendarDate(`${text}-01`);

export function isCalendarDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

export const formatCalendarDate = (day) =>
  formatDate(new Date(`${day}T00:00:00Z`), 'UTC');
