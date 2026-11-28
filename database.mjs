import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';

const scope = new AsyncLocalStorage();
const environment = process.env;
const remote = Boolean(environment.TURSO_DATABASE_URL || environment.VERCEL === '1');
let database;
let pending = Promise.resolve();

if (remote) {
  if (!environment.TURSO_DATABASE_URL || !environment.TURSO_AUTH_TOKEN) {
    throw new Error('Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN before starting the hosted app.');
  }
  const {createClient} = await import('@libsql/client');
  database = createClient({url: environment.TURSO_DATABASE_URL, authToken: environment.TURSO_AUTH_TOKEN});
} else {
  const directory = environment.DATA_DIR || 'data';
  mkdirSync(directory, {recursive: true});
  database = new DatabaseSync(join(directory, 'market.sqlite'));
  database.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
}

function serializeLocal(work) {
  const result = pending.then(work);
  pending = result.catch(() => {});
  return result;
}

function query(mode, sql, args) {
  const transaction = scope.getStore();
  if (remote) {
    return (transaction ?? database).execute({sql, args}).then((result) => {
      if (mode === 'get') return result.rows[0];
      if (mode === 'all') return result.rows;
      return {changes: result.rowsAffected, lastInsertRowid: Number(result.lastInsertRowid)};
    });
  }
  const execute = () => database.prepare(sql)[mode](...args);
  return transaction ? execute() : serializeLocal(execute);
}

export const get = (sql, ...args) => query('get', sql, args);
export const all = (sql, ...args) => query('all', sql, args);
export const run = (sql, ...args) => query('run', sql, args);

export function initializeLocal(schema) {
  if (remote) return;
  database.exec(schema);
  if (!database.prepare('PRAGMA table_info(products)').all().some((column) => column.name === 'photo')) {
    database.exec("ALTER TABLE products ADD COLUMN photo TEXT NOT NULL DEFAULT ''");
  }
}

async function writeTransaction(work) {
  if (remote) {
    const transaction = await openRemoteTransaction();
    try {
      const result = await scope.run(transaction, work);
      await transaction.commit();
      return result;
    } finally {
      transaction.close();
    }
  }
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = await scope.run(true, work);
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

async function openRemoteTransaction() {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await database.transaction('write');
    } catch (error) {
      if (!['SQLITE_BUSY', 'SQLITE_LOCKED'].includes(error.code) || attempt >= 3) throw error;
      await pause(40 * 2 ** attempt);
    }
  }
}

export function transaction(work) {
  return remote ? writeTransaction(work) : serializeLocal(() => writeTransaction(work));
}

export const isRemoteDatabase = remote;
