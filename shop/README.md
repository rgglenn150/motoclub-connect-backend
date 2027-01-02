# 3D print shop

A small private tool that shares this server with motoclub connect, and nothing else:

- Requests: `/api/3d-print-shop/…`, added by one line in `server.js`.
- Records: the `3DPrintShop` database, over its own connection (`SHOP_MONGO_URI`).
- Sign-in: motoclub accounts, checked by `middlewares/authMiddleware.js`. Only accounts on the
  shop's own list get in; club roles don't matter.

Nothing outside this folder may import from it, and it imports only the sign-in check from
outside. If it can't start or reach its database, it answers "unavailable" and motoclub
carries on. `test/isolation.test.js` checks this.

## Access

Run on the server, with its settings loaded:

    node shop/scripts/access.js add <email> <label>
    node shop/scripts/access.js list
    node shop/scripts/access.js remove <account ID>

## The limited key

One key, made and switched off on the settings page, lets Claude log prints and save draft
quotes for the owner. It works only under `/api/3d-print-shop/by-key/`, and `by-key.js` lists
everything it opens; the other addresses don't accept it. Only its hash is stored. It never
gets a customer's name, a payment or another quote. What it adds is marked `addedBy: 'chat'`.

## History

Every save adds one entry to `events`, in the same transaction (Weeboo-3D-App spec 007). The entries
are made in `services/history.js`; a save without one fails `test/history.test.js`. Entries describe
what happened and are never read to calculate anything, with one exception: the reports take the
day an order was delivered or cancelled from them. They hold no customer names or keys.
At the first start with a history, `earlier.js` fills in what the older records still tell, once.

## Reports and expenses

`domain/reports.js` works out every report from the records at each visit (Weeboo-3D-App spec 009);
`services/reports.js` only reads. Totals are never stored, and each is sent with the amounts it is
made of. Its tests use a year worked out by hand (`test/year.js`).

## Backup

- The settings page can download every record as one file, and restore such a file while the
  shop is empty. A restore keeps everything or nothing: the records are read back and compared.
- With `SHOP_BACKUP_KEY` set, the server looks once an hour whether today's copy exists. If not,
  it makes one, encrypts it, stores it as a private file at Cloudinary (`3d-print-shop-backups/`)
  and reads it back. The last 14 are kept. An empty shop gets no copy.
- Without the key the copies can't be read, so keep it somewhere outside the server too.
- A field added to `records.js` makes older backups unusable until `backup/restore.js` fills it
  in: raise `VERSION` in `backup/file.js` and handle the older one. A field listed as `optional`
  is the exception: it may be missing. So are the kinds in
  `ADDED_LATER` (`backup/file.js`): the history is filled in, and expenses start empty.

Run on the server, with its settings loaded:

    node shop/scripts/backup.js now
    node shop/scripts/backup.js list
    node shop/scripts/backup.js get <day> > backup.json

## Tests

They need a MongoDB replica set on this computer, named in `MONGO_LOCAL_URI_TEST`. Each file
uses a temporary database of its own.

    npx mocha --timeout 30000 --exit 'shop/test/**/*.test.js'

`test/examples.json` holds answers from the Mac version of the shop. Both must give the same amounts.

## Rules

- Money is in centavos, weight in hundredths of a gram, supplies in hundredths of a piece or meter.
- Every save has an `Idempotency-Key`. The same key never saves twice.
- Prints, payments, expenses, stock history and the shop's history can't be edited or deleted. Prints, payments
  and expenses can be cancelled once.
