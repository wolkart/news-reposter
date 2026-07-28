import { Bot, InlineKeyboard, InputFile } from 'grammy'
import { env } from './env.ts'
import { log } from './log.ts'
import { resolved } from './settings.ts'
import { escapeHtml } from './html.ts'
import type { Media } from './types.ts'

/** Один экземпляр на процесс: сюда же позже подключится панель настроек. */
export const bot = new Bot(env.botToken)

/** Лимит подписи к медиа в Telegram. Текст длиннее уходит отдельным сообщением. */
const CAPTION_LIMIT = 1024

export async function publish(text: string, media: Media | null): Promise<void> {
  const chat = resolved.targetChannel

  if (media) {
    const file = new InputFile(media.data)
    const fits = text.length <= CAPTION_LIMIT

    try {
      if (media.kind === 'video') {
        await bot.api.sendVideo(chat, file, fits ? { caption: text } : {})
      } else {
        await bot.api.sendPhoto(chat, file, fits ? { caption: text } : {})
      }

      // Текст не влез в подпись — досылаем отдельным сообщением, ничего не теряя.
      if (!fits) {
        await bot.api.sendMessage(chat, text, { link_preview_options: { is_disabled: true } })
      }
      return
    } catch (error) {
      // Telegram придирчив к медиа: PHOTO_INVALID_DIMENSIONS на баннерах,
      // отказы по весу и формату. Картинка — дополнение, пост — суть,
      // поэтому падаем на текст, а не теряем публикацию целиком.
      log.warn(`медиа не принято, публикую текстом: ${error instanceof Error ? error.message : error}`)
    }
  }

  await bot.api.sendMessage(chat, text, { link_preview_options: { is_disabled: true } })
}

/**
 * Показывает готовый пост админу с кнопками одобрения.
 *
 * Медиа не сохраняем ни на диск, ни в базу: Telegram принял файл и вернул
 * file_id — по нему тот же бот опубликует его в канал без повторной загрузки
 * и без повторной генерации картинки.
 */
export async function sendPreview(
  text: string,
  media: Media | null,
  source: string,
  keyboard: InlineKeyboard,
): Promise<{ fileId: string | null; kind: 'photo' | 'video' | null }> {
  // Оба куска — из чужого источника, поэтому экранируем: иначе Telegram
  // отклонит сообщение с любым `<`, а подобранный текст протащит разметку.
  const header = `🕵️ <b>На одобрение</b> · ${escapeHtml(source)}\n\n`
  const safeText = escapeHtml(text)
  const fits = safeText.length <= CAPTION_LIMIT - header.length

  if (media) {
    const file = new InputFile(media.data)
    const caption = fits
      ? header + safeText
      : header + safeText.slice(0, CAPTION_LIMIT - header.length - 1) + '…'
    const options = { caption, parse_mode: 'HTML' as const, reply_markup: keyboard }

    try {
      if (media.kind === 'video') {
        const message = await bot.api.sendVideo(env.adminChatId, file, options)
        return { fileId: message.video.file_id, kind: 'video' }
      }
      // Telegram отдаёт несколько размеров — последний самый крупный.
      const message = await bot.api.sendPhoto(env.adminChatId, file, options)
      return { fileId: message.photo.at(-1)?.file_id ?? null, kind: 'photo' }
    } catch (error) {
      log.warn(`медиа не принято, показываю текстом: ${error instanceof Error ? error.message : error}`)
    }
  }

  await bot.api.sendMessage(env.adminChatId, header + safeText, {
    parse_mode: 'HTML',
    reply_markup: keyboard,
    link_preview_options: { is_disabled: true },
  })
  return { fileId: null, kind: null }
}

/** Публикует одобренный пост, переиспользуя file_id из превью. */
export async function publishByFileId(
  text: string,
  fileId: string | null,
  kind: 'photo' | 'video' | null,
): Promise<void> {
  const chat = resolved.targetChannel

  if (!fileId || !kind) {
    await bot.api.sendMessage(chat, text, { link_preview_options: { is_disabled: true } })
    return
  }

  const fits = text.length <= CAPTION_LIMIT

  if (kind === 'video') {
    await bot.api.sendVideo(chat, fileId, fits ? { caption: text } : {})
  } else {
    await bot.api.sendPhoto(chat, fileId, fits ? { caption: text } : {})
  }

  if (!fits) {
    await bot.api.sendMessage(chat, text, { link_preview_options: { is_disabled: true } })
  }
}

/** Отчёты и падения — в личку админу. Заменяет вкладку Executions в n8n. */
export async function notifyAdmin(text: string): Promise<void> {
  try {
    await bot.api.sendMessage(env.adminChatId, text, {
      link_preview_options: { is_disabled: true },
    })
  } catch (error) {
    log.error('не смог уведомить админа', error)
  }
}
