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
      recurring_id INTEGER,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(user_id)
    );
  `);

  // Миграция для баз, созданных до появления recurring_id.
  try {
    db.run('ALTER TABLE contributions ADD COLUMN recurring_id INTEGER');
  } catch {
    // колонка уже существует — игнорируем
  }

  // Шаблоны регулярных (ежемесячных) взносов.
  db.run(`
    CREATE TABLE IF NOT EXISTS recurring_fees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      amount REAL NOT NULL,
      due_day INTEGER NOT NULL,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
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
// Upsert: создаём пользователя или обновляем username/first_name,
// но не затираем уже сохранённые значения пустыми (напр. при /add_user).
export function addUser(userId: number, username: string, firstName: string): void {
  db.run(
    `INSERT INTO users (user_id, username, first_name) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       username = CASE WHEN excluded.username != '' THEN excluded.username ELSE users.username END,
       first_name = CASE WHEN excluded.first_name != '' THEN excluded.first_name ELSE users.first_name END`,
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
export function addContribution(
  userId: number,
  period: string,
  amount: number,
  dueDate: string,
  recurringId: number | null = null
): number {
  db.run('INSERT INTO contributions (user_id, period, amount, due_date, recurring_id) VALUES (?, ?, ?, ?, ?)',
    [userId, period, amount, dueDate, recurringId]);
  const result = db.exec('SELECT last_insert_rowid() as id');
  const id = result[0].values[0][0] as number;
  saveDatabase();
  return id;
}

// Существует ли уже взнос по шаблону за период для пользователя (дедуп генерации).
export function contributionExistsForRecurring(recurringId: number, period: string, userId: number): boolean {
  const stmt = db.prepare(
    'SELECT 1 FROM contributions WHERE recurring_id = ? AND period = ? AND user_id = ? LIMIT 1');
  stmt.bind([recurringId, period, userId]);
  const exists = stmt.step();
  stmt.free();
  return exists;
}

// Невыплаченные взносы со сроком не позже cutoffDate.
// Для напоминаний передаём (сегодня + N дней) — попадают и будущие, и просроченные.
// Для /debtors передаём сегодня — попадают со сроком сегодня и раньше.
export function getDebtors(cutoffDate: string): Array<any> {
  const stmt = db.prepare(`
    SELECT c.id, c.user_id, c.period, c.amount, c.due_date, c.reminder_count, u.username, u.first_name
    FROM contributions c
    JOIN users u ON c.user_id = u.user_id
    WHERE c.status = 'pending' AND c.due_date <= ?
  `);
  stmt.bind([cutoffDate]);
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

// Удаление взноса вместе с его квитанциями.
export function deleteContribution(id: number): void {
  db.run('DELETE FROM receipts WHERE contribution_id = ?', [id]);
  db.run('DELETE FROM contributions WHERE id = ?', [id]);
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

// Текущий ответ админа по квитанции ('pending' | 'confirmed' | 'rejected')
export function getReceiptResponse(receiptId: number): string | undefined {
  const stmt = db.prepare('SELECT admin_response FROM receipts WHERE id = ?');
  stmt.bind([receiptId]);
  let result: string | undefined;
  if (stmt.step()) {
    result = stmt.getAsObject().admin_response as string;
  }
  stmt.free();
  return result;
}

// ─── Шаблоны регулярных взносов ────────────────
export interface RecurringFee {
  id: number;
  title: string;
  amount: number;
  due_day: number;
}

export function addRecurringFee(title: string, amount: number, dueDay: number): number {
  db.run('INSERT INTO recurring_fees (title, amount, due_day) VALUES (?, ?, ?)', [title, amount, dueDay]);
  const result = db.exec('SELECT last_insert_rowid() as id');
  const id = result[0].values[0][0] as number;
  saveDatabase();
  return id;
}

export function getActiveRecurringFees(): RecurringFee[] {
  const stmt = db.prepare('SELECT id, title, amount, due_day FROM recurring_fees WHERE active = 1');
  const rows: any[] = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows as RecurringFee[];
}

// Удаление (деактивация) шаблона. Уже созданные взносы не трогаем.
export function deleteRecurringFee(id: number): void {
  db.run('UPDATE recurring_fees SET active = 0 WHERE id = ?', [id]);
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