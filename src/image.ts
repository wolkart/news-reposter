import { env } from './env.ts'
import { log } from './log.ts'
import { safeFetch } from './net.ts'
import { imageBrief, type ImageBrief } from './llm.ts'
import { settings } from './settings.ts'
import type { ImageMode, Media, Post } from './types.ts'

/** Боты не могут загружать файлы крупнее 50 МБ. Берём с запасом. */
const MAX_BYTES = 45 * 1024 * 1024

async function download(url: string): Promise<Buffer> {
  const response = await safeFetch(url, {}, 30_000)
  if (!response.ok) throw new Error(`${response.status} на ${url.slice(0, 80)}`)

  const declared = Number(response.headers.get('content-length') ?? 0)
  if (declared > MAX_BYTES) throw new Error(`файл ${Math.round(declared / 1e6)} МБ — не влезет`)

  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.byteLength > MAX_BYTES) throw new Error('файл больше 45 МБ — не влезет')
  return buffer
}

/** Ступень 1: медиа из исходного поста. Бесплатно и всегда релевантно. */
async function fromOriginal(post: Post): Promise<Media | null> {
  if (post.videoUrl) {
    return { kind: 'video', data: await download(post.videoUrl), origin: 'original' }
  }
  if (post.imageUrl) {
    return { kind: 'photo', data: await download(post.imageUrl), origin: 'original' }
  }
  return null
}

/** Ступень 2: фотосток по ключевым словам из брифа. */
async function fromStock(brief: ImageBrief): Promise<Media | null> {
  if (!env.pexelsKey) return null
  const query = brief.keywords.join(' ').trim()
  if (!query) return null

  const url = new URL('https://api.pexels.com/v1/search')
  url.searchParams.set('query', query)
  url.searchParams.set('per_page', '1')
  url.searchParams.set('orientation', 'landscape')

  const response = await fetch(url, {
    headers: { authorization: env.pexelsKey },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`Pexels ${response.status}`)

  const data = (await response.json()) as { photos?: { src?: Record<string, string> }[] }
  const src = data.photos?.[0]?.src
  const pick = src?.['large'] ?? src?.['original'] ?? src?.['medium']
  if (!pick) return null

  return { kind: 'photo', data: await download(pick), origin: 'stock' }
}

/** Рекурсивно ищет первое поле с base64-картинкой — форма ответа у Gemini варьируется. */
function findBase64(node: unknown, depth = 0): string | null {
  if (depth > 8 || node === null || typeof node !== 'object') return null

  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findBase64(item, depth + 1)
      if (found) return found
    }
    return null
  }

  const record = node as Record<string, unknown>
  for (const key of ['data', 'bytesBase64Encoded', 'b64_json', 'inlineData']) {
    const value = record[key]
    if (typeof value === 'string' && value.length > 512) return value
  }
  for (const value of Object.values(record)) {
    const found = findBase64(value, depth + 1)
    if (found) return found
  }
  return null
}

/** Ступень 3: генерация по контексту новости. */
async function fromGenerator(brief: ImageBrief): Promise<Media | null> {
  if (!env.geminiKey || !brief.imagePrompt) return null

  const endpoint =
    `https://generativelanguage.googleapis.com/v1/models/${settings.imageModel}:generateContent`

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'x-goog-api-key': env.geminiKey, 'content-type': 'application/json' },
    signal: AbortSignal.timeout(120_000),
    body: JSON.stringify({
      contents: [{ parts: [{ text: brief.imagePrompt }] }],
      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE'],
        responseFormat: { image: { aspectRatio: '16:9' } },
      },
    }),
  })

  if (!response.ok) throw new Error(`Gemini ${response.status}: ${(await response.text()).slice(0, 200)}`)

  const base64 = findBase64(await response.json())
  if (!base64) throw new Error('в ответе Gemini нет картинки (сменилась форма ответа?)')

  return { kind: 'photo', data: Buffer.from(base64, 'base64'), origin: 'generate' }
}

/**
 * Лестница: идём по ступеням из настроек, первая сработавшая выигрывает.
 * Упавшая ступень пишет строку в лог и не прерывает публикацию — пост
 * выйдет текстом, а не потеряется.
 */
export async function resolveImage(post: Post, chain: ImageMode[]): Promise<Media | null> {
  let brief: ImageBrief | null = null
  let briefFailed = false

  // Бриф нужен и стоку, и генератору — берём один раз на пост. Если модель
  // его не отдала, второй раз не просим: ответ будет тот же, а вызов платный.
  const getBrief = async (): Promise<ImageBrief> => {
    if (briefFailed) throw new Error('бриф уже не получился выше')
    try {
      return (brief ??= await imageBrief(post))
    } catch (error) {
      briefFailed = true
      throw error
    }
  }

  for (const mode of chain) {
    try {
      if (mode === 'original') {
        const media = await fromOriginal(post)
        if (media) return media
        continue
      }

      // Ключа нет — ступень всё равно вернёт null, так что не заказываем бриф.
      // Иначе платный вызов модели уходил бы впустую на каждом посте.
      if (mode === 'stock' && !env.pexelsKey) continue
      if (mode === 'generate' && !env.geminiKey) continue

      const media = mode === 'stock' ? await fromStock(await getBrief()) : await fromGenerator(await getBrief())
      if (media) return media
    } catch (error) {
      log.warn(`картинка, ступень ${mode}: ${error instanceof Error ? error.message : error}`)
    }
  }

  return null
}
