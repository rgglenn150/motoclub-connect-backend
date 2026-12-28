import { refuse, send, unavailable } from './result.js';

/**
 * The only door between motoclub and the shop. Whatever goes wrong inside the shop,
 * motoclub starts and keeps answering, and the shop's address says "unavailable".
 */
export function mountShop(
  uri = process.env.SHOP_MONGO_URI,
  load = () => import('./app.js')
) {
  let shop = null;
  if (uri) {
    Promise.resolve()
      .then(load)
      .then(({ createShop }) => {
        shop = createShop(uri).handler;
      })
      .catch((error) =>
        console.error('The 3D print shop did not start:', error?.message)
      );
  }
  return (req, res) => {
    if (!shop) return send(res, unavailable());
    const failed = () => {
      if (!res.headersSent) {
        send(res, refuse('failed', 'Something went wrong. Please try again.'));
      }
    };
    try {
      return shop(req, res, failed);
    } catch (error) {
      console.error('3D print shop:', error?.stack);
      return failed();
    }
  };
}
