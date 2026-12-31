import {
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  existsSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const BACKUPS_KEPT = 7;

const SCHEMA_VERSION = 1;

const SCHEMA = `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  -- single-use links: an invite makes a new user, a reset sets the password
  -- of the user it names
  CREATE TABLE links (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    makes_admin INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE folders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES folders(id),
    name TEXT NOT NULL
  );
  CREATE INDEX folders_user ON folders(user_id);
  CREATE TABLE designs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    folder_id TEXT REFERENCES folders(id),
    name TEXT NOT NULL,
    scene TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    -- the browser tab that saved last, and the number of that save
    writer TEXT,
    writer_seq INTEGER NOT NULL DEFAULT 0,
    thumbnail BLOB,
    share_token TEXT UNIQUE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  );
  CREATE INDEX designs_user ON designs(user_id);
  -- images belong to one design, so no other design can lose or expose them
  CREATE TABLE files (
    design_id TEXT NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (design_id, id)
  );
`;

export const openDatabase = (dataDir) => {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dataDir, "designs.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
  const { user_version: version } = db.prepare("PRAGMA user_version").get();
  if (version > SCHEMA_VERSION) {
    throw new Error("The database was made by a newer version of this server");
  }
  if (version === 0) {
    transaction(db, () => {
      db.exec(SCHEMA);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    });
  }
  return db;
};

export const transaction = (db, run) => {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};

/** Writes today's copy of the database, unless there is one already. */
export const backUp = (db, dataDir, now = new Date()) => {
  const dir = path.join(dataDir, "backups");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, `designs-${now.toISOString().slice(0, 10)}.db`);
  if (!existsSync(target)) {
    const partial = `${target}.partial`;
    rmSync(partial, { force: true });
    db.prepare("VACUUM INTO ?").run(partial);
    renameSync(partial, target);
  }
  const backups = readdirSync(dir)
    .filter((name) => /^designs-\d{4}-\d\d-\d\d\.db$/.test(name))
    .sort();
  for (const name of backups.slice(0, -BACKUPS_KEPT)) {
    rmSync(path.join(dir, name));
  }
  return target;
};
