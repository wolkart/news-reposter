import { log } from '../log.ts'
import { stripHtml } from '../html.ts'
import { safeFetch } from '../net.ts'
import type { Post } from '../types.ts'

// t.me/s/<channel> — публичная веб-версия канала. Это скрейпинг HTML, не API:
// если Telegram поменяет разметку, регексы ниже отвалятся. Регексы портированы
// из n8n-ноды «Парсинг» как есть — они уже проверены на живых каналах.
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'

const POST_BLOCK =
  /<div class="tgme_widget_message_wrap js-widget_message_wrap">[\s\S]*?(?=<div class="tgme_widget_message_wrap js-widget_message_wrap">|<div class="tgme_widget_message_centered|<\/section>)/g

const POST_ID = /data-post="([^"]+)"/
const AUTHOR = /<a class="tgme_widget_message_owner_name"[^>]*><span dir="auto">([^<]+)<\/span><\/a>/
const TEXT = /<div class="tgme_widget_message_text js-message_text"[^>]*>([\s\S]*?)<\/div>/
const PHOTO = /<a class="tgme_widget_message_photo_wrap[^>]*style="[^>]*background-image:url\('([^']+)'\)/
const VIDEO_SRC = /<video[^>]+src="([^"]+)"/
const DATE = /<a class="tgme_widget_message_date" href="([^"]+)"><time datetime="([^"]+)"/

export async function readTelegram(channel: string): Promise<Post[]> {
  const handle = channel.replace(/^@/, '').replace(/^https?:\/\/t\.me\/(s\/)?/, '')
  const url = `https://t.me/s/${handle}`

  const response = await safeFetch(url, { headers: { 'user-agent': UA } })
  if (!response.ok) {
    throw new Error(`t.me/${handle} вернул ${response.status}`)
  }
  const html = await response.text()

  const posts: Post[] = []

  for (const match of html.matchAll(POST_BLOCK)) {
    const block = match[0]

    const postId = block.match(POST_ID)?.[1]
    const dateMatch = block.match(DATE)
    if (!postId || !dateMatch?.[2]) continue // без id и даты пост бесполезен

    const text = stripHtml(block.match(TEXT)?.[1])
    if (!text) continue // сервисные сообщения и посты из одних медиа пропускаем

    posts.push({
      id: `tg:${postId}`,
      feed: `tg:${handle}`,
      source: block.match(AUTHOR)?.[1]?.trim() || handle,
      text,
      url: dateMatch[1] ?? url,
      imageUrl: block.match(PHOTO)?.[1],
      videoUrl: block.match(VIDEO_SRC)?.[1],
      publishedAt: new Date(dateMatch[2]),
    })
  }

  if (posts.length === 0) {
    // Не бросаем: канал мог быть пустым. Но если это повторяется — разметка сменилась.
    log.warn(`tg:${handle} — не распознал ни одного поста (проверь разметку t.me)`)
  }

  return posts
}
