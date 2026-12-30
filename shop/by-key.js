import { rateLimit } from 'express-rate-limit';
import { choices } from './pages.js';
import { refuse, send } from './result.js';
import { listOrders } from './services/orders.js';
import {
  cancelPrint,
  getPrint,
  listPrints,
  logPrint,
} from './services/prints.js';
import { draftsBy, saveDraftBy } from './services/quotes.js';
import { getSettings, shopToday } from './services/settings.js';

/**
 * Everything the limited key opens (Weeboo-3D-App spec 005, ADR-0004). It works only on these
 * addresses, so anything added to the shop later stays closed to it.
 */
const BY = 'chat';
const MOST_PRINTS = 50;

/** Open orders by what they need. Never the customer, the price or the notes. */
async function openOrders(records) {
  const open = await listOrders(records, { view: 'open' });
  const byId = async (kind, ids) =>
    new Map(
      (await records.find(kind, { _id: { $in: ids } })).map((r) => [r.id, r])
    );
  const orders = await byId(
    'orders',
    open.map((o) => o.id)
  );
  const quotes = await byId(
    'quotes',
    [...orders.values()].map((o) => o.quoteId)
  );
  return open.map(({ id, title, quantity, good }) => ({
    id,
    title,
    quantity,
    good,
    perPiece: {
      supplies: quotes
        .get(orders.get(id).quoteId)
        .supplies.map(({ supplyId, name, amountPerPiece }) => ({
          supplyId,
          name,
          amount: amountPerPiece,
        })),
    },
  }));
}

export const KEY_PAGES = {
  '/start': async (records) => {
    const settings = await getSettings(records);
    return {
      shopName: settings.shopName,
      currencySymbol: settings.currencySymbol,
      today: await shopToday(records),
      defaultPackaging: settings.packagingPerPiece,
      ratesToCheck: settings.ratesToCheck,
      ...(await choices(records, null)),
      orders: await openOrders(records),
    };
  },
  '/quotes': async (records) => ({ quotes: await draftsBy(records, BY) }),
  '/prints': async (records) => ({
    prints: (await listPrints(records, { failedOnly: false }))
      .filter((print) => print.addedBy === BY)
      .slice(0, MOST_PRINTS),
  }),
};

export const KEY_SAVES = {
  'POST /quotes': (records, body) => saveDraftBy(records, BY, null, body),
  'PUT /quotes/:id': (records, body, id) => saveDraftBy(records, BY, id, body),
  'POST /prints': (records, body) =>
    logPrint(records, body, undefined, { addedBy: BY }),
  'POST /prints/:id/cancel': async (records, body, id) =>
    (await getPrint(records, id))?.addedBy === BY
      ? cancelPrint(records, id, body, { addedBy: BY })
      : refuse('not_found', 'This print no longer exists.'),
};

const keyIn = (req) =>
  /^Bearer (.+)$/.exec(req.get('Authorization') ?? '')?.[1];

export const checkKey = (keys) => async (req) =>
  (await keys.accepts(keyIn(req)))
    ? null
    : refuse(
        'signed_out',
        "This key doesn't work. Make a new one in the shop's settings."
      );

/** Counts only refused keys, per address. */
export const limitWrongKeys = (limit) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: false,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    requestWasSuccessful: (req, res) => res.statusCode !== 401,
    handler: (req, res) =>
      send(
        res,
        refuse('too_many', 'Too many wrong keys. Please wait 15 minutes.')
      ),
  });
