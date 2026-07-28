import { log } from './log.ts'
import { stripHtml } from './html.ts'

/**
 * Дочитывает статью по ссылке, когда лента отдала только анонс.
 *
 * Без readability и jsdom: выкидываем заведомо служебные блоки, берём
 * содержимое <article> если оно есть, и собираем абзацы. На новостных
 * сайтах этого достаточно, а тащить парсер DOM ради трёх регулярок — нет.
 */

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'

const NOISE = /<(script|style|nav|header|footer|aside|form|figure)\b[\s\S]*?<\/\1>/gi
const ARTICLE = /<article\b[^>]*>([\s\S]*?)<\/article>/i
const PARAGRAPH = /<p\b[^>]*>([\s\S]*?)<\/p>/gi

/** Абзацы короче этого — подписи, копирайты и «читайте также». */
const MIN_PARAGRAPH = 40

/** Больше модели всё равно не нужно, а токены платные. */
const MAX_ARTICLE = 6000

export async function fetchArticle(url: string): Promise<string | null> {
  const response = await fetch(url, {
    headers: { 'user-agent': UA },
    signal: AbortSignal.timeout(15_000),
  })

  if (!response.ok) throw new Error(`${response.status}`)
  if (!(response.headers.get('content-type') ?? '').includes('html')) return null

  const html = (await response.text()).slice(0, 2_000_000).replace(NOISE, '')
  const scope = html.match(ARTICLE)?.[1] ?? html

  // Издания дублируют лид в разных местах разметки (у The Verge он приходил
  // дважды), поэтому одинаковые абзацы отбрасываем.
  const seen = new Set<string>()
  const paragraphs: string[] = []

  for (const match of scope.matchAll(PARAGRAPH)) {
    const text = stripHtml(match[1])
    if (text.length < MIN_PARAGRAPH) continue

    const key = text.slice(0, 120).toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)

    paragraphs.push(text)
    if (paragraphs.join('\n\n').length > MAX_ARTICLE) break
  }

  const result = paragraphs.join('\n\n').trim().slice(0, MAX_ARTICLE)
  return result.length > 0 ? result : null
}

/**
 * Возвращает лучший доступный текст: если в ленте огрызок, а на странице
 * есть полная статья — берёт её. Не смог дочитать — молча оставляет что было.
 */
export async function enrich(text: string, url: string, threshold: number): Promise<string> {
  if (text.length >= threshold) return text

  try {
    const full = await fetchArticle(url)
    if (full && full.length > text.length) {
      log.info(`  дочитал статью: ${text.length} → ${full.length} симв`)
      return full
    }
  } catch (error) {
    log.warn(`не смог дочитать ${url.slice(0, 60)}: ${error instanceof Error ? error.message : error}`)
  }

  return text
}
