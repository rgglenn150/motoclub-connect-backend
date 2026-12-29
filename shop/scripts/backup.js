/**
 * The shop's daily copies. Run on the server:
 *   node shop/scripts/backup.js now          make today's copy, if there is none yet
 *   node shop/scripts/backup.js list         the days that have a copy
 *   node shop/scripts/backup.js get <day>    write that day's backup file, readable, to the output
 * What "get" writes holds customers' names. It can be restored on the shop's settings page.
 */
import dotenv from 'dotenv';
import { dailyFrom, makeDailyCopy } from '../backup/daily.js';
import { unlock } from '../backup/secret.js';
import { openDatabase } from '../db.js';

dotenv.config();
const [action, day] = process.argv.slice(2);
const setup = dailyFrom(process.env);
const SAID = {
  made: "Made today's copy, and read it back to check it.",
  already: "Today's copy is already there.",
  empty: 'The shop has no records yet, so there is nothing to copy.',
};

async function now() {
  if (!process.env.SHOP_MONGO_URI) throw new Error('SHOP_MONGO_URI is not set');
  const shop = openDatabase(process.env.SHOP_MONGO_URI);
  try {
    console.log(SAID[await makeDailyCopy(shop, setup)]);
  } finally {
    await shop.close();
  }
}

try {
  if (!setup) {
    throw new Error(
      'SHOP_BACKUP_KEY (at least 32 characters) or the Cloudinary settings are missing'
    );
  }
  if (action === 'now') {
    await now();
  } else if (action === 'list') {
    console.log((await setup.storage.days()).join('\n') || 'No copies yet.');
  } else if (action === 'get' && /^\d{4}-\d{2}-\d{2}$/.test(day ?? '')) {
    const file = unlock(await setup.storage.load(day), setup.key);
    process.stdout.write(JSON.stringify(file));
  } else {
    throw new Error('Use: now, list, or get <day, such as 2026-12-31>');
  }
} catch (error) {
  console.error(error?.message);
  process.exitCode = 1;
}
