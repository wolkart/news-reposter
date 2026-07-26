import { Bot, InputFile } from 'grammy'
import { env } from './env.ts'
import { log } from './log.ts'
import type { Media } from './types.ts'

/** Один экземпляр на процесс: сюда же позже подключится панель настроек. */
export const bot = new Bot(env.botToken)

/** Лимит подписи к медиа в Telegram. Текст длиннее уходит отдельным сообщением. */
const CAPTION_LIMIT = 1024

export async function publish(text: string, media: Media | null): Promise<void> {
  const chat = env.targetChannel

  if (!media) {
    await bot.api.sendMessage(chat, text, { link_preview_options: { is_disabled: true } })
    return
  }

  const file = new InputFile(media.data)
  const fits = text.length <= CAPTION_LIMIT

  if (media.kind === 'video') {
    await bot.api.sendVideo(chat, file, fits ? { caption: text } : {})
  } else {
    await bot.api.sendPhoto(chat, file, fits ? { caption: text } : {})
  }

  // Текст не влез в подпись — досылаем отдельным сообщением, чтобы ничего не потерять.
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
