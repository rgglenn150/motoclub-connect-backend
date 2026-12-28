import authMiddleware from '../middlewares/authMiddleware.js';
import { refuse, send } from './result.js';

/** Motoclub decides whether the sign-in is real. Its own answers are replaced by the shop's. */
export const signedIn = (req, res, next) =>
  authMiddleware(
    req,
    {
      status: () => ({
        json: () => send(res, refuse('signed_out', 'Please sign in.')),
      }),
    },
    next
  );

/** Asked at every request, so taking an account off the list works at once. Club roles don't count. */
export async function onAccessList(access, user) {
  const accountId = user?._id;
  return typeof accountId === 'string' && (await access.has(accountId));
}
