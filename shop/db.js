import mongoose from 'mongoose';
import { makeFile, readAll } from './backup/file.js';
import { restoreInto } from './backup/restore.js';
import { startHistory } from './earlier.js';
import { keyStore } from './keys.js';
import { prepare, recordsIn } from './records.js';
import { refuse } from './result.js';
import { record } from './services/history.js';

export const DATABASE = '3DPrintShop';

class TooSlow extends Error {}

const { MongoClient } = mongoose.mongo;

/** Any reason the connection couldn't be opened or prepared. */
class NotConnected extends Error {}

/** The shop's own small connection. It opens at first use, so motoclub never waits for it. */
export function openDatabase(
  uri,
  { name = DATABASE, timeLimit = 10_000 } = {}
) {
  async function open() {
    let client;
    try {
      client = new MongoClient(uri, {
        appName: '3d-print-shop',
        maxPoolSize: 5,
        serverSelectionTimeoutMS: 5_000,
        socketTimeoutMS: 10_000,
      });
      await client.connect();
      const db = client.db(name);
      await prepare(db);
      await startHistory(db);
      return { client, db };
    } catch (error) {
      // A client that failed to connect once can't be used again.
      await client?.close().catch(() => {});
      throw new NotConnected(error?.message, { cause: error });
    }
  }
  let opened = null;
  const connect = () =>
    (opened ??= open().catch((error) => {
      opened = null; // the next request tries again
      throw error;
    }));
  const collection = async (kind) => (await connect()).db.collection(kind);

  async function runTransaction(work) {
    const { client, db } = await connect();
    const session = client.startSession();
    try {
      return await session.withTransaction(
        async () => {
          const result = await work(session, db);
          if (result?.ok === false) await session.abortTransaction();
          return result;
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
          readPreference: 'primary',
        }
      );
    } finally {
      await session.endSession();
    }
  }

  /**
   * Everything `work` does is kept, or nothing when it fails or answers with a refusal.
   * After the time limit the answer is "unavailable", because it isn't known yet whether it
   * was kept. Sending the same key again then finds out. (The driver's own `timeoutMS` can't
   * be used: with it, reading more than about 100 records fails.)
   */
  async function transaction(work) {
    let timer;
    const tooLate = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new TooSlow()), timeLimit);
    });
    try {
      return await Promise.race([runTransaction(work), tooLate]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Saves happen one at a time: each takes the turn first, so of two at once the later one
   * starts again and sees what the first saved.
   */
  const inTurn = (save) =>
    transaction(async (session, db) => {
      await db
        .collection('turn')
        .updateOne({ _id: 1 }, { $inc: { number: 1 } }, { session });
      return save(db, session);
    });

  /** The same key again gives the first answer. */
  const once = ({ key, content }, save) =>
    inTurn(async (db, session) => {
      const requests = db.collection('requests');
      const earlier = await requests.findOne({ _id: key }, { session });
      if (earlier) {
        return earlier.content === content
          ? earlier.result
          : refuse(
              'not_allowed',
              'This was already saved with other details. Reload the page to see it.'
            );
      }
      const result = await save(db, session);
      if (result.ok) {
        await requests.insertOne(
          { _id: key, content, result, at: new Date() },
          { session }
        );
      }
      return result;
    });

  /** Not a normal save: that would keep the answer, and with it the key, for a week. */
  const withKeys = (action, work) =>
    inTurn(async (db, session) => {
      const answer = await work(
        keyStore(async () => db.collection('keys'), session)
      );
      if (answer) {
        const entry = { action, areas: ['settings'] };
        await record(recordsIn(db, session), entry);
      }
      return answer;
    });

  let backup = null;

  return {
    /** Reads that all see the same moment, even while something is being saved. */
    read: (work) => transaction((session, db) => work(recordsIn(db, session))),

    write: (request, save) =>
      once(request, (db, session) => save(recordsIn(db, session))),

    /** All records of one moment, as a backup file. Asking twice at once makes it once. */
    backup: () =>
      (backup ??= transaction(async (session, db) =>
        makeFile(await readAll(db, session))
      ).finally(() => (backup = null))),
    /** Puts the records of an opened backup file into an empty shop, all or none. */
    restore: (request, file) =>
      once(request, (db, session) => restoreInto(db, session, file)),

    access: {
      async has(accountId) {
        const access = await collection('access');
        return (await access.findOne({ _id: accountId })) !== null;
      },
      list: async () => (await collection('access')).find().toArray(),
      add: async (accountId, label) =>
        (await collection('access')).updateOne(
          { _id: accountId },
          { $set: { label }, $setOnInsert: { since: new Date() } },
          { upsert: true }
        ),
      async remove(accountId) {
        const access = await collection('access');
        return (await access.deleteOne({ _id: accountId })).deletedCount === 1;
      },
    },
    keys: {
      ...keyStore(() => collection('keys')),
      make: (accountId) => withKeys('key.made', (keys) => keys.make(accountId)),
      end: () => withKeys('key.ended', (keys) => keys.end()),
    },
    /** The database itself, for the tests. */
    raw: async () => (await connect()).db,
    connect,
    async close() {
      const connection = await opened?.catch(() => null);
      await connection?.client.close();
    },
  };
}

const { mongo } = mongoose;
const UNREACHABLE = [
  NotConnected,
  mongo.MongoServerSelectionError,
  mongo.MongoNetworkError,
  mongo.MongoNotConnectedError,
  mongo.MongoTopologyClosedError,
  TooSlow,
];

/** True when the database couldn't be reached or didn't answer in time. */
export const isUnavailable = (error) =>
  UNREACHABLE.some((type) => error instanceof type) ||
  error?.hasErrorLabel?.('TransientTransactionError') === true ||
  error?.hasErrorLabel?.('UnknownTransactionCommitResult') === true;
