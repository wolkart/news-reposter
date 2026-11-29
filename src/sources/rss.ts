import { createHash } from 'node:crypto'
import { XMLParser } from 'fast-xml-parser'
import { stripHtml } from '../html.ts'
import { safeFetch } from '../net.ts'
import type { Post } from '../types.ts'

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: true,
})

/** RSS и Atom отдают одиночный элемент объектом, а не массивом из одного. */
function toArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

/** Значение может прийти строкой, числом или объектом с #text — приводим к строке. */
function text(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') return value || undefined
  if (typeof value === 'number') return String(value)
  if (typeof value === 'object' && '#text' in (value as Record<string, unknown>)) {
    return text((value as Record<string, unknown>)['#text'])
  }
  return undefined
}

function hash(input: string): string {
  return createHash('sha1').update(input).digest('hex').slice(0, 16)
}

/**
 * YouTube и часть медиа-фидов кладут описание и превью не в сам entry,
 * а внутрь <media:group>. Ищем в обоих местах.
 */
function scopes(entry: Record<string, unknown>): Record<string, unknown>[] {
  const group = entry['media:group']
  return group && typeof group === 'object' && !Array.isArray(group)
    ? [entry, group as Record<string, unknown>]
    : [entry]
}

function findBody(entry: Record<string, unknown>): string {
  for (const scope of scopes(entry)) {
    for (const key of ['content:encoded', 'content', 'description', 'summary', 'media:description']) {
      const value = text(scope[key])
      if (value) return value
    }
  }
  return ''
}

/** Картинка лежит в четырёх разных местах в зависимости от фида. Проверяем по порядку. */
function findImage(entry: Record<string, unknown>): string | undefined {
  for (const scope of scopes(entry)) {
    for (const enclosure of toArray<Record<string, unknown>>(scope['enclosure'] as never)) {
      const type = text(enclosure['@_type']) ?? ''
      const url = text(enclosure['@_url'])
      if (url && (type.startsWith('image/') || !type)) return url
    }

    // media:content бывает и видео (у YouTube это swf-плеер) — берём только картинки
    for (const key of ['media:thumbnail', 'media:content']) {
      for (const media of toArray<Record<string, unknown>>(scope[key] as never)) {
        const type = text(media['@_type']) ?? ''
        const url = text(media['@_url'])
        if (url && (type.startsWith('image/') || !type)) return url
      }
    }
  }

  return findBody(entry).match(/<img[^>]+src=["']([^"']+)["']/i)?.[1]
}

function parseDate(raw: string | undefined): Date {
  if (!raw) return new Date()
  const date = new Date(raw)
  return Number.isNaN(date.getTime()) ? new Date() : date
}

/**
 * Находит адрес ленты по обычному адресу сайта.
 *
 * Человек не знает, что такое RSS-адрес, и знать не должен: он вставляет
 * techcrunch.com, а ленту ищем мы. Сначала смотрим, что сайт объявил у себя
 * в <head> — так делают почти все. Если не объявил, пробуем привычные пути.
 */
const FEED_LINK = /<link\b[^>]*>/gi
const COMMON_PATHS = ['/rss', '/feed', '/rss.xml', '/feed.xml', '/atom.xml', '/index.xml']

export async function discoverFeed(input: string): Promise<string> {
  const target = /^https?:\/\//i.test(input) ? input : `https://${input}`

  // Вставили сразу адрес ленты — проверяем и возвращаем как есть.
  try {
    await readRss(target)
    return target
  } catch {
    // Не лента. Значит это страница сайта — идём искать.
  }

  const response = await safeFetch(target, { headers: { 'user-agent': 'news-reposter/0.1' } })
  const html = await response.text()

  const candidates: string[] = []
  for (const tag of html.matchAll(FEED_LINK)) {
    const element = tag[0]
    if (!/rel=["']?alternate/i.test(element)) continue
    if (!/type=["']?application\/(rss|atom)\+xml/i.test(element)) continue
    const href = element.match(/href=["']([^"']+)["']/i)?.[1]
    if (href) candidates.push(new URL(href, response.url || target).toString())
  }

  for (const path of COMMON_PATHS) {
    candidates.push(new URL(path, target).toString())
  }

  for (const candidate of candidates) {
    try {
      const posts = await readRss(candidate)
      if (posts.length > 0) return candidate
    } catch {
      // Этот вариант не подошёл — пробуем следующий.
    }
  }

  throw new Error('не нашёл ленту на этом сайте')
}

export async function readRss(feedUrl: string): Promise<Post[]> {
  const response = await safeFetch(feedUrl, { headers: { 'user-agent': 'news-reposter/0.1' } })
  if (!response.ok) {
    throw new Error(`${feedUrl} вернул ${response.status}`)
  }

  const parsed = parser.parse(await response.text()) as Record<string, any>

  const isAtom = Boolean(parsed.feed)
  const channel = isAtom ? parsed.feed : parsed.rss?.channel ?? parsed['rdf:RDF']
  if (!channel) throw new Error(`${feedUrl} — не похоже на RSS или Atom`)

  const feedTitle = text(channel.title) ?? new URL(feedUrl).hostname
  const entries = toArray<Record<string, unknown>>(isAtom ? channel.entry : channel.item)

  const posts: Post[] = []

  for (const entry of entries) {
    // Atom: <link href="...">, RSS: <link>текст</link>
    const link =
      text(entry['link']) ??
      toArray<Record<string, unknown>>(entry['link'] as never)
        .map((candidate) => text(candidate['@_href']))
        .find(Boolean)
    if (!link) continue

    const guid = text(entry['guid']) ?? text(entry['id'])
    const title = text(entry['title'])
    const clean = stripHtml(findBody(entry))
    if (!clean && !title) continue

    posts.push({
      id: `rss:${guid ? hash(guid) : hash(link)}`,
      feed: `rss:${feedUrl}`,
      source: feedTitle,
      title,
      text: clean,
      url: link,
      imageUrl: findImage(entry),
      publishedAt: parseDate(
        text(entry['pubDate']) ?? text(entry['published']) ?? text(entry['updated']) ?? text(entry['dc:date']),
      ),
    })
  }

  return posts
}
