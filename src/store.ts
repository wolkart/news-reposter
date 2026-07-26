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
