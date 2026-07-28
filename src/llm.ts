import { env } from './env.ts'
import { resolved, settings } from './settings.ts'
import type { Post } from './types.ts'

const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions'

/**
 * Один вызов к OpenRouter. Модель — любой slug из каталога, поэтому
 * мультимодельность здесь бесплатна: меняется строка в настройках.
 */
async function complete(system: string, user: string, model = settings.model): Promise<string> {
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${resolved.openrouterKey}`,
      'content-type': 'application/json',
      'x-openrouter-title': 'news-reposter',
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }),
  })

  if (!response.ok) {
    throw new Error(`OpenRouter ${response.status}: ${(await response.text()).slice(0, 300)}`)
  }

  const data = (await response.json()) as {
    choices?: { message?: { content?: string } }[]
    error?: { message?: string }
  }

  if (data.error) throw new Error(`OpenRouter: ${data.error.message ?? 'unknown error'}`)

  const content = data.choices?.[0]?.message?.content?.trim()
  if (!content) throw new Error('OpenRouter вернул пустой ответ')
  return content
}

/** Собирает то, что уходит модели: у RSS есть заголовок, у Telegram нет. */
function postBody(post: Post): string {
  return post.title ? `${post.title}\n\n${post.text}` : post.text
}

export async function rewrite(post: Post): Promise<string> {
  const system = `${settings.rewritePrompt}\n\n6. ДЛИНА:\n   - Уложись в ${settings.maxChars} символов`
  return complete(system, postBody(post))
}

export type ImageBrief = {
  /** Промпт для генератора картинки */
  imagePrompt: string
  /** 2–3 слова для поиска по стоку */
  keywords: string[]
}

const BRIEF_SYSTEM = `Ты подбираешь иллюстрацию к новости.

Верни СТРОГО JSON без markdown-обёртки:
{"imagePrompt": "...", "keywords": ["...", "..."]}

imagePrompt — описание фотореалистичной иллюстрации к новости на английском, 1-2 предложения.
Без текста и надписей на картинке. Без узнаваемых реальных людей, логотипов и брендов.

keywords — 2-3 слова на английском для поиска по фотостоку. Общие и предметные
(например "city traffic", "server room"), не имена собственные.`

/** Вытаскивает JSON даже если модель обернула его в ```json — так надёжнее на любой модели. */
function extractJson(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/)
  const candidate = fenced?.[1]?.trim() ?? raw.trim()
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end === -1) throw new Error('в ответе нет JSON')
  return JSON.parse(candidate.slice(start, end + 1))
}

export async function imageBrief(post: Post): Promise<ImageBrief> {
  const raw = await complete(BRIEF_SYSTEM, postBody(post).slice(0, 2000))
  const parsed = extractJson(raw) as Partial<ImageBrief>

  const imagePrompt = typeof parsed.imagePrompt === 'string' ? parsed.imagePrompt.trim() : ''
  const keywords = Array.isArray(parsed.keywords)
    ? parsed.keywords.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
    : []

  if (!imagePrompt && keywords.length === 0) throw new Error('брифа для картинки нет')
  return { imagePrompt, keywords }
}
