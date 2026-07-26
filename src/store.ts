import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { env } from './env.ts'
import type { Post } from './types.ts'

mkdirSync(dirname(env.dbPath), { recursive: true })

const db = new DatabaseSync(env.dbPath)

db.exec(`
  CREATE TABLE IF NOT EXISTS seen (
    id           TEXT PRIMARY KEY,
    source       TEXT NOT NULL,
    published_at TEXT,
    seen_at      TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS runs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at TEXT NOT NULL,
    found      INTEGER NOT NULL DEFAULT 0,
    published  INTEGER NOT NULL DEFAULT 0,
    error      TEXT
  ) STRICT;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;
`)

const selectSeen = db.prepare('SELECT 1 FROM seen WHERE id = ?')
const insertSeen = db.prepare(
  'INSERT OR IGNORE INTO seen (id, source, published_at, seen_at) VALUES (?, ?, ?, ?)',
)
const insertRun = db.prepare('INSERT INTO runs (started_at) VALUES (?)')
const finishRun = db.prepare('UPDATE runs SET found = ?, published = ?, error = ? WHERE id = ?')
const countSeen = db.prepare('SELECT COUNT(*) AS n FROM seen')

export function isSeen(id: string): boolean {
  return selectSeen.get(id) !== undefined
}

export function markSeen(post: Post): void {
  insertSeen.run(post.id, post.source, post.publishedAt.toISOString(), new Date().toISOString())
}

export function seenCount(): number {
  return (countSeen.get() as { n: number }).n
}

/** Открывает запись о прогоне и возвращает функцию для её закрытия. */
export function startRun(): (found: number, published: number, error?: string) => void {
  const { lastInsertRowid } = insertRun.run(new Date().toISOString())
  return (found, published, error) => {
    finishRun.run(found, published, error ?? null, lastInsertRowid)
  }
}

const selectLastRun = db.prepare(
  'SELECT started_at, found, published, error FROM runs ORDER BY id DESC LIMIT 1',
)

export type RunRecord = {
  started_at: string
  found: number
  published: number
  error: string | null
}

export function lastRun(): RunRecord | undefined {
  return selectLastRun.get() as RunRecord | undefined
}

// --- Настройки. Источник правды — эта таблица, не файл. ---

const selectSettings = db.prepare('SELECT key, value FROM settings')
const upsertSetting = db.prepare(
  'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
)

export function readSettings(): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const row of selectSettings.all() as { key: string; value: string }[]) {
    try {
      result[row.key] = JSON.parse(row.value)
    } catch {
      // Битую строку молча пропускаем — останется значение по умолчанию.
    }
  }
  return result
}

export function writeSetting(key: string, value: unknown): void {
  upsertSetting.run(key, JSON.stringify(value))
}
