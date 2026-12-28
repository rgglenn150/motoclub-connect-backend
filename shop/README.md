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

## Tests

They need a MongoDB replica set on this computer, named in `MONGO_LOCAL_URI_TEST`. Each file
uses a temporary database of its own.

    npx mocha --timeout 30000 --exit 'shop/test/**/*.test.js'

`test/examples.json` holds answers from the Mac version of the shop. Both must give the same amounts.

## Rules

- Money is in centavos, weight in hundredths of a gram, supplies in hundredths of a piece or meter.
- Every save has an `Idempotency-Key`. The same key never saves twice.
- Prints, payments and stock history can't be edited or deleted. Prints and payments can be cancelled once.
