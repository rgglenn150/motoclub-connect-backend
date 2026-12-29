/** What every request answers. `fields` maps a field name to a message the owner can act on. */
export const done = (data) => ({ ok: true, data });
export const invalid = (fields) => ({
  ok: false,
  error: 'invalid',
  message: 'Please check the marked fields.',
  fields,
});
export const refuse = (error, message) => ({ ok: false, error, message });

export const unavailable = () =>
  refuse(
    'unavailable',
    "The shop can't be reached right now. Please try again; nothing is saved twice."
  );

const STATUS = {
  invalid: 400,
  signed_out: 401,
  no_access: 403,
  not_found: 404,
  locked: 409,
  not_allowed: 409,
  count_too_low: 409,
  too_large: 413,
  too_many: 429,
  failed: 500,
  unavailable: 503,
};

export const send = (res, result) =>
  res
    .status(result.ok ? 200 : STATUS[result.error])
    .set('Cache-Control', 'no-store')
    .json(result);
