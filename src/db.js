// src/db.js - Quản lý cơ sở dữ liệu SQLite (chống trùng lặp & lưu trạng thái xử lý)
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      msg_id TEXT PRIMARY KEY,
      chat_id TEXT,
      chat_name TEXT,
      sender TEXT,
      sender_name TEXT,
      timestamp INTEGER,
      type TEXT,
      body TEXT,
      media_path TEXT,
      processed INTEGER DEFAULT 0,
      written_to_excel INTEGER DEFAULT 0,
      last_error TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_processed ON messages(processed);
    CREATE INDEX IF NOT EXISTS idx_timestamp ON messages(timestamp);
  `);

  const cols = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
  if (!cols.includes('sender_name')) {
    db.exec('ALTER TABLE messages ADD COLUMN sender_name TEXT');
  }

  return db;
}

export function alreadyExists(db, msgId) {
  return !!db.prepare('SELECT 1 FROM messages WHERE msg_id = ?').get(msgId);
}

export function saveMessage(db, m) {
  db.prepare(`
    INSERT OR IGNORE INTO messages
      (msg_id, chat_id, chat_name, sender, sender_name, timestamp, type, body, media_path)
    VALUES
      (@msg_id, @chat_id, @chat_name, @sender, @sender_name, @timestamp, @type, @body, @media_path)
  `).run({ sender_name: '', ...m });
}

export function markProcessed(db, msgId, { writtenToExcel = false, error = null } = {}) {
  db.prepare(`
    UPDATE messages
    SET processed = 1, written_to_excel = ?, last_error = ?
    WHERE msg_id = ?
  `).run(writtenToExcel ? 1 : 0, error, msgId);
}

export function listUnprocessed(db, limit = 500) {
  return db
    .prepare('SELECT * FROM messages WHERE processed = 0 ORDER BY timestamp ASC LIMIT ?')
    .all(limit);
}

export function getMessage(db, msgId) {
  return db.prepare('SELECT * FROM messages WHERE msg_id = ?').get(msgId);
}
