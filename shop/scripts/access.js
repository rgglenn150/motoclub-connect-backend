/**
 * Who may open the 3D print shop. Run on the server:
 *   node shop/scripts/access.js add <motoclub email> <label>
 *   node shop/scripts/access.js remove <account ID>
 *   node shop/scripts/access.js list
 * Motoclub's database is only read, to find the account ID of an email.
 */
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { openDatabase } from '../db.js';

dotenv.config();
const [action, who, ...label] = process.argv.slice(2);

async function accountIdOf(email) {
  const motoclub = await mongoose
    .createConnection(process.env.MONGO_URI)
    .asPromise();
  try {
    const user = await motoclub
      .collection('users')
      .findOne({ email }, { projection: { _id: 1 } });
    return user && String(user._id);
  } finally {
    await motoclub.close();
  }
}

if (!process.env.SHOP_MONGO_URI) {
  console.error('SHOP_MONGO_URI is not set.');
  process.exit(1);
}
const shop = openDatabase(process.env.SHOP_MONGO_URI);
try {
  if (action === 'add' && who && label.length > 0) {
    const accountId = await accountIdOf(who);
    if (accountId) {
      await shop.access.add(accountId, label.join(' '));
      console.log(`Added ${accountId} (${label.join(' ')})`);
    } else {
      console.error('No motoclub account has that email.');
      process.exitCode = 1;
    }
  } else if (action === 'remove' && who) {
    const removed = await shop.access.remove(who);
    console.log(removed ? `Removed ${who}` : `${who} was not on the list`);
  } else if (action === 'list') {
    for (const { _id, label: name, since } of await shop.access.list()) {
      console.log(`${_id}  ${name}  since ${since.toISOString().slice(0, 10)}`);
    }
  } else {
    console.error('Use: add <email> <label>, remove <account ID>, or list');
    process.exitCode = 1;
  }
} finally {
  await shop.close();
}
