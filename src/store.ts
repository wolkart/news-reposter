import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { env } from './env.ts'
import type { Post } from './types.ts'

mkdirSync(dirname(env.dbPath), { recursive: true })

const db = new DatabaseSync(env.dbPath)

// Спрашиваем до создания таблиц: потом базу прежней версии не отличить.
const knewSources =
  db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'read_sources'").get() !== undefined

db.exec(`
  CREATE TABLE IF NOT EXISTS seen (
    id           TEXT PRIMARY KEY,
    source       TEXT NOT NULL,
    published_at TEXT,
    seen_at      TEXT NOT NULL
  ) STRICT;

  -- Какие источники уже читали. Отдельно от seen: один и тот же пост бывает
  -- в двух лентах, а в seen он записан один раз.
  CREATE TABLE IF NOT EXISTS read_sources (
    feed TEXT PRIMARY KEY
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

  -- Очередь на одобрение. Медиа не храним: держим file_id превью,
  -- которое Telegram уже принял, и публикуем по нему же.
  CREATE TABLE IF NOT EXISTS queue (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id    TEXT NOT NULL,
    source     TEXT NOT NULL,
    text       TEXT NOT NULL,
    file_id    TEXT,
    media_kind TEXT,
    created_at TEXT NOT NULL
  ) STRICT;
`)

// Пустая строка вместо адреса — метка «память от прежней версии»: посты в ней
// есть, а откуда они, неизвестно. Без метки после обновления все источники
// сочлись бы новыми, и свежие посты молча пропали бы.
if (!knewSources) {
  db.exec("INSERT INTO read_sources SELECT '' WHERE EXISTS (SELECT 1 FROM seen)")
}

const selectSource = db.prepare('SELECT 1 FROM read_sources WHERE feed = ?')
const insertSource = db.prepare('INSERT OR IGNORE INTO read_sources (feed) VALUES (?)')
const deleteSource = db.prepare('DELETE FROM read_sources WHERE feed = ?')

export function isSourceRead(feed: string): boolean {
  return selectSource.get(feed) !== undefined
}

export function hasOldMemory(): boolean {
  return isSourceRead('')
}

/** Принимает источники памяти прежней версии за уже читанные. Один раз. */
export function adoptSources(feeds: string[]): void {
  for (const feed of feeds) insertSource.run(feed)
  deleteSource.run('')
}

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
  insertSource.run(post.feed)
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

// --- Очередь на одобрение ---

export type QueueItem = {
  id: number
  post_id: string
  source: string
  text: string
  file_id: string | null
  media_kind: 'photo' | 'video' | null
}

const insertQueued = db.prepare(
  'INSERT INTO queue (post_id, source, text, file_id, media_kind, created_at) VALUES (?, ?, ?, ?, ?, ?)',
)
const selectQueued = db.prepare('SELECT * FROM queue WHERE id = ?')
const deleteQueued = db.prepare('DELETE FROM queue WHERE id = ?')
const countQueued = db.prepare('SELECT COUNT(*) AS n FROM queue')

export function enqueue(item: Omit<QueueItem, 'id'>): number {
  const { lastInsertRowid } = insertQueued.run(
    item.post_id,
    item.source,
    item.text,
    item.file_id,
    item.media_kind,
    new Date().toISOString(),
  )
  return Number(lastInsertRowid)
}

const updateQueuedFile = db.prepare('UPDATE queue SET file_id = ?, media_kind = ? WHERE id = ?')

export function setQueuedFile(
  id: number,
  fileId: string | null,
  kind: 'photo' | 'video' | null,
): void {
  updateQueuedFile.run(fileId, kind, id)
}

export function getQueued(id: number): QueueItem | undefined {
  return selectQueued.get(id) as QueueItem | undefined
}

export function takeQueued(id: number): QueueItem | undefined {
  const row = getQueued(id)
  if (row) deleteQueued.run(id)
  return row
}

export function queueSize(): number {
  return (countQueued.get() as { n: number }).n
}

const dropOld = db.prepare('DELETE FROM queue WHERE created_at < ?')
const dropExcess = db.prepare(
  'DELETE FROM queue WHERE id NOT IN (SELECT id FROM queue ORDER BY id DESC LIMIT ?)',
)

/**
 * Выбрасывает из очереди то, на что не ответили.
 * Возвращает, сколько выкинуто — строкой в лог, чтобы пропажа не была тихой.
 */
export function pruneQueue(maxAgeHours: number, maxSize: number, clearAll = false): number {
  if (clearAll) return Number(db.prepare('DELETE FROM queue').run().changes)

  let removed = 0

  if (maxAgeHours > 0) {
    const cutoff = new Date(Date.now() - maxAgeHours * 3600_000).toISOString()
    removed += Number(dropOld.run(cutoff).changes)
  }

  if (maxSize > 0) {
    removed += Number(dropExcess.run(maxSize).changes)
  }

  return removed
}
