import { createHash } from 'node:crypto';
import express from 'express';
import { onAccessList, signedIn } from './access.js';
import { dailyFrom, startDaily } from './backup/daily.js';
import { MOST_SENT, openFile } from './backup/restore.js';
import { isUnavailable, openDatabase } from './db.js';
import { checkKey, KEY_PAGES, KEY_SAVES, limitWrongKeys } from './by-key.js';
import * as pages from './pages.js';
import { done, invalid, refuse, send, unavailable } from './result.js';
import * as expenses from './services/expenses.js';
import * as orders from './services/orders.js';
import * as payments from './services/payments.js';
import * as prints from './services/prints.js';
import * as quotes from './services/quotes.js';
import { saveSettings } from './services/settings.js';
import * as spools from './services/spools.js';
import * as supplies from './services/supplies.js';
import { check, idSchema } from './validation.js';

/** Contract: Weeboo-3D-App specs/004-shop-online/contracts/README.md */
export const PAGES = {
  '/me': pages.me,
  '/settings': pages.settings,
  '/customers': pages.customers,
  '/quotes': pages.quotes,
  '/quotes/form': pages.newQuote,
  '/quotes/:id': pages.quote,
  '/filament': pages.spools,
  '/filament/:id': pages.spool,
  '/supplies': pages.supplies,
  '/supplies/:id': pages.supply,
  '/orders': pages.orders,
  '/orders/:id': pages.order,
  '/prints': pages.prints,
  '/prints/:id': pages.print,
  '/history': pages.history,
  '/reports': pages.overviewReport,
  '/reports/expenses': pages.expensesReport,
  '/reports/filament': pages.filamentReport,
  '/reports/prints': pages.printsReport,
  '/reports/orders': pages.ordersReport,
};

/** Each gets the records and what was sent, and for one record its number in between. */
const forOne = (save) => (records, body, id) => save(records, id, body);

/** The number of a quote comes from the address, never from what was sent. */
const quoteWith = (records, body, id = null) =>
  quotes.saveQuote(records, { ...body, id });

async function createOrder(records, body) {
  const quoteId = check(idSchema, body?.quoteId);
  return quoteId.ok
    ? orders.createOrder(records, quoteId.data)
    : invalid({ quoteId: 'Pick a quote' });
}

export const SAVES = {
  'PATCH /settings': saveSettings,
  'POST /quotes': quoteWith,
  'PUT /quotes/:id': quoteWith,
  'DELETE /quotes/:id': forOne(quotes.deleteQuote),
  'POST /quotes/:id/status': (records, body, id) =>
    quotes.setQuoteStatus(records, id, body?.status),
  'POST /quotes/:id/undo': forOne(quotes.undoQuoteDecision),
  'POST /filament': (records, body) => spools.addSpool(records, body),
  'PUT /filament/:id': forOne(spools.editSpool),
  'POST /filament/:id/correct': forOne(spools.correctSpool),
  'POST /filament/:id/archive': forOne(spools.archiveSpool),
  'POST /filament/:id/restore': forOne(spools.restoreSpool),
  'POST /supplies': (records, body) => supplies.addSupply(records, body),
  'PUT /supplies/:id': forOne(supplies.editSupply),
  'POST /supplies/:id/buy': forOne(supplies.buySupply),
  'POST /supplies/:id/use': forOne(supplies.recordUse),
  'POST /supplies/:id/count': forOne(supplies.correctSupply),
  'POST /supplies/:id/archive': forOne(supplies.archiveSupply),
  'POST /supplies/:id/restore': forOne(supplies.restoreSupply),
  'POST /orders': createOrder,
  'PATCH /orders/:id': forOne(orders.editOrder),
  'POST /orders/:id/stage': (records, body, id) =>
    orders.setOrderStage(records, id, body?.stage),
  'POST /prints': (records, body) => prints.logPrint(records, body),
  'POST /prints/:id/cancel': forOne(prints.cancelPrint),
  'POST /payments': (records, body) => payments.recordPayment(records, body),
  'POST /payments/:id/cancel': forOne(payments.cancelPayment),
  'POST /expenses': (records, body) => expenses.addExpense(records, body),
  'POST /expenses/:id/cancel': forOne(expenses.cancelExpense),
};

const NO_KEY = 'This save has no key, so it was refused.';
const keyOf = (req) => {
  const key = req.get('Idempotency-Key');
  return key && key.length <= 100 ? key : null;
};

const notFound = () => refuse('not_found', 'This page does not exist.');

/** Undefined for an address without a number, null for one that can't be a record's number. */
function numberIn({ id }) {
  if (id === undefined) return undefined;
  return /^[1-9]\d{0,14}$/.test(id) ? Number(id) : null;
}

const searchIn = ({
  search,
  status,
  view,
  archived,
  low,
  failed,
  area,
  before,
  month,
}) => ({
  search: typeof search === 'string' ? search.slice(0, 120) : '',
  status,
  view,
  archived: archived === '1',
  low: low === '1',
  failed: failed === '1',
  area,
  month,
  before: numberIn({ id: before }) ?? null,
});

const fingerprint = (req) =>
  createHash('sha256')
    .update(
      `${req.method} ${req.baseUrl}${req.path}\n${JSON.stringify(req.body ?? null)}`
    )
    .digest('hex');

const NOT_A_FILE = "This file can't be read as a backup. Nothing was restored.";
const receive = express.raw({ type: 'application/gzip', limit: MOST_SENT });
/** A compressed backup file. Motoclub's own limit is for forms, and is much smaller. */
const receiveFile = (req, res, next) =>
  receive(req, res, (error) => {
    if (!error) return next();
    return send(
      res,
      error.type === 'entity.too.large'
        ? refuse(
            'too_large',
            'This file is too large to be a backup of the shop. Nothing was restored.'
          )
        : refuse('invalid', NOT_A_FILE)
    );
  });

/** Every error ends here, so none can reach motoclub. Only the error itself is logged, never records. */
const answer = (work) => async (req, res, next) => {
  try {
    const result = await work(req, res);
    if (result) send(res, result);
    else next();
  } catch (error) {
    console.error('3D print shop:', error?.stack);
    if (res.headersSent) return;
    send(
      res,
      isUnavailable(error)
        ? unavailable()
        : refuse(
            'failed',
            'Something went wrong and nothing was saved. Please try again.'
          )
    );
  }
};

function addPages(router, shop, addresses) {
  for (const [path, page] of Object.entries(addresses)) {
    router.get(
      path,
      answer(async (req) => {
        const id = numberIn(req.params);
        const data =
          id === null
            ? null
            : await shop.read((records) =>
                page(records, id, searchIn(req.query))
              );
        return data ? done(data) : notFound();
      })
    );
  }
}

function addSaves(router, shop, addresses) {
  for (const [address, save] of Object.entries(addresses)) {
    const [method, path] = address.split(' ');
    router[method.toLowerCase()](
      path,
      answer(async (req) => {
        const id = numberIn(req.params);
        if (id === null) return notFound();
        const key = keyOf(req);
        if (!key) return refuse('invalid', NO_KEY);
        return shop.write({ key, content: fingerprint(req) }, (records) =>
          save(records, req.body, id)
        );
      })
    );
  }
}

/** The addresses for the limited key. They never look at a sign-in, and the others never at the key. */
function openToKey(shop, wrongKeys) {
  const router = express.Router();
  if (Number.isFinite(wrongKeys)) router.use(limitWrongKeys(wrongKeys));
  router.use(answer(checkKey(shop.keys)));
  addPages(router, shop, KEY_PAGES);
  addSaves(router, shop, KEY_SAVES);
  router.post(
    '/quotes/price',
    answer((req) => shop.read((records) => quotes.priceOnly(records, req.body)))
  );
  router.use(answer(async () => notFound()));
  return router;
}

export function createShop(uri, { wrongKeys = 10, ...options } = {}) {
  const shop = openDatabase(uri, options);
  // A first try at start. When it fails, the next request tries again.
  shop
    .connect()
    .catch((error) => console.error('3D print shop database:', error?.message));
  const daily = dailyFrom(process.env);
  if (daily) startDaily(shop, daily);

  const router = express.Router();
  router.use('/by-key', openToKey(shop, wrongKeys));
  router.use(signedIn);
  router.use(
    answer(async (req) =>
      (await onAccessList(shop.access, req.user))
        ? null
        : refuse('no_access', "This account doesn't have access to the shop.")
    )
  );

  addPages(router, shop, PAGES);
  addSaves(router, shop, SAVES);

  router.post(
    '/key',
    answer(async (req) => done({ key: await shop.keys.make(req.user._id) }))
  );
  router.delete(
    '/key',
    answer(async () => {
      await shop.keys.end();
      return done(null);
    })
  );

  router.get(
    '/backup/file',
    answer(async () => ({ ok: true, data: await shop.backup() }))
  );
  router.post(
    '/backup/restore',
    receiveFile,
    answer(async (req) => {
      const key = keyOf(req);
      if (!key) return refuse('invalid', NO_KEY);
      if (!Buffer.isBuffer(req.body)) return refuse('invalid', NOT_A_FILE);
      const opened = await openFile(req.body);
      const content = createHash('sha256').update(req.body).digest('hex');
      return opened.ok ? shop.restore({ key, content }, opened.data) : opened;
    })
  );

  router.use(answer(async () => notFound()));
  return { handler: router, shop };
}
