"use strict";
// Opens the SQLite database (Node's built-in node:sqlite, no native packages needed).
const { DatabaseSync } = require("node:sqlite");
const fs = require("fs");
const path = require("path");

const DB_PATH = process.env.DB_PATH || path.join(__dirname, "data", "transcript.db");
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const SCHEMA_VERSION = 3;   // 1-2: earlier versions of this project. 3: merged project (school-email administrators).

let db = new DatabaseSync(DB_PATH);
let backedUpTo = null;
const hasTables = () => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()
  || db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'students'").get();

// A database from an older version has a different layout. It is never deleted: it is renamed to a
// .bak file next to the new one and a fresh database is created.
if (db.prepare("PRAGMA user_version").get().user_version < SCHEMA_VERSION && hasTables()) {
  db.close();
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  backedUpTo = DB_PATH + "." + stamp + ".bak";
  fs.renameSync(DB_PATH, backedUpTo);
  for (const ext of ["-wal", "-shm"]) if (fs.existsSync(DB_PATH + ext)) fs.renameSync(DB_PATH + ext, backedUpTo + ext);
  db = new DatabaseSync(DB_PATH);
  console.log("An older database was found and kept as " + backedUpTo + ". A new database was created.");
}
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");

db.exec(fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8"));
db.exec("PRAGMA user_version = " + SCHEMA_VERSION);

// Run fn inside a transaction; roll back if it throws.
function tx(fn) {
  db.exec("BEGIN");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

function getSetting(key, fallback) {
  const r = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return r ? r.value : fallback;
}
function setSetting(key, value) {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, String(value));
}

module.exports = { db, tx, backedUpTo, DB_PATH, getSetting, setSetting };
