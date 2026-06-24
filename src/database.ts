import initSqlJs, { Database } from 'sql.js';
import fs from 'fs';
import path from 'path';
import { config } from './config';

let db: Database;

// Сохранение базы на диск
function saveDatabase(): void {
  const data = db.export();
  const buffer = Buffer.from(data);
  const dir = path.dirname(config.DATABASE_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(config.DATABASE_PATH, buffer);
}

// Инициализация базы
export async function initDatabase(): Promise<void> {
  const SQL = await initSqlJs();

  if (fs.existsSync(config.DATABASE_PATH)) {
    const fileBuffer = fs.readFileSync(config.DATABASE_PATH);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      user_id INTEGER PRIMARY KEY,
      username TEXT,
      first_name TEXT,
      is_admin INTEGER DEFAULT 0
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS contributions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      period TEXT NOT NULL,
      amount REAL NOT NULL,
      status TEXT DEFAULT 'pending',
      due_date TEXT NOT NULL,
      reminder_count INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(user_id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contribution_id INTEGER NOT NULL,
      file_id TEXT NOT NULL,
      submitted_at TEXT DEFAULT (datetime('now')),
      admin_response TEXT DEFAULT 'pending',
      FOREIGN KEY (contribution_id) REFERENCES contributions(id)
    );
  `);

  saveDatabase();
  console.log('📦 База данных инициализирована');
}

// ─── Пользователи ──────────────────────────────
export function addUser(userId: number, username: string, firstName: string): void {
  db.run('INSERT OR IGNORE INTO users (user_id, username, first_name) VALUES (?, ?, ?)',
    [userId, username, firstName]);
  saveDatabase();
}

export function getAllUsers(): Array<{ user_id: number; username: string; first_name: string }> {
  const stmt = db.prepare('SELECT user_id, username, first_name FROM users');
  const rows: any[] = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

// ─── Взносы ────────────────────────────────────
export function addContribution(userId: number, period: string, amount: number, dueDate: string): number {
  db.run('INSERT INTO contributions (user_id, period, amount, due_date) VALUES (?, ?, ?, ?)',
    [userId, period, amount, dueDate]);
  const result = db.exec('SELECT last_insert_rowid() as id');
  const id = result[0].values[0][0] as number;
  saveDatabase();
  return id;
}

export function getDebtors(currentDate: string): Array<any> {
  const stmt = db.prepare(`
    SELECT c.id, c.user_id, c.period, c.amount, c.due_date, c.reminder_count, u.username
    FROM contributions c
    JOIN users u ON c.user_id = u.user_id
    WHERE c.status = 'pending' AND c.due_date < ?
  `);
  stmt.bind([currentDate]);
  const rows: any[] = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

export function getContributionsByUser(userId: number): Array<any> {
  const stmt = db.prepare('SELECT id, period, amount, status, due_date, reminder_count FROM contributions WHERE user_id = ?');
  stmt.bind([userId]);
  const rows: any[] = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

export function updateContributionStatus(contributionId: number, status: string): void {
  db.run('UPDATE contributions SET status = ? WHERE id = ?', [status, contributionId]);
  saveDatabase();
}

export function incrementReminderCount(contributionId: number): void {
  db.run('UPDATE contributions SET reminder_count = reminder_count + 1 WHERE id = ?', [contributionId]);
  saveDatabase();
}

export function getContributionById(id: number): any | undefined {
  const stmt = db.prepare('SELECT * FROM contributions WHERE id = ?');
  stmt.bind([id]);
  let row;
  if (stmt.step()) {
    row = stmt.getAsObject();
  }
  stmt.free();
  return row;
}

// ─── Квитанции ─────────────────────────────────
export function addReceipt(contributionId: number, fileId: string): number {
  db.run('INSERT INTO receipts (contribution_id, file_id) VALUES (?, ?)', [contributionId, fileId]);
  const result = db.exec('SELECT last_insert_rowid() as id');
  const id = result[0].values[0][0] as number;
  saveDatabase();
  return id;
}

export function updateReceiptResponse(receiptId: number, response: string): void {
  db.run('UPDATE receipts SET admin_response = ? WHERE id = ?', [response, receiptId]);
  saveDatabase();
}

// Получить contribution_id по receipt_id
export function getContributionIdByReceiptId(receiptId: number): number | undefined {
  const stmt = db.prepare('SELECT contribution_id FROM receipts WHERE id = ?');
  stmt.bind([receiptId]);
  let result: number | undefined;
  if (stmt.step()) {
    result = stmt.getAsObject().contribution_id as number;
  }
  stmt.free();
  return result;
}