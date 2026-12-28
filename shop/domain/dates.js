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

/** Due dates, print dates and payment dates are plain days such as "2026-12-27", because the owner thinks in days. */
export const calendarDate = (date, timeZone) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);

export function isCalendarDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

export const formatCalendarDate = (day) =>
  formatDate(new Date(`${day}T00:00:00Z`), 'UTC');
