import { InlineKeyboard } from 'grammy'
import type { Context } from 'grammy'
import { env } from './env.ts'
import { log } from './log.ts'
import { settings, setSetting } from './settings.ts'
import { lastRun, seenCount } from './store.ts'
import { bot } from './telegram-api.ts'
import { runOnce } from './run.ts'

/**
 * Панель настроек. Одно сообщение, которое редактируется на месте, —
 * иначе чат превращается в кашу и ощущение продукта пропадает.
 *
 * Заменяет собой config-файл: клиенту не нужно заходить в код.
 */

/** Чего ждём от следующего текстового сообщения. null — ничего. */
let pending: 'tg' | 'rss' | 'prompt' | 'model' | null = null

const MODELS = [
  'openai/gpt-4.1-mini',
  'openai/gpt-4.1',
  'anthropic/claude-sonnet-5',
  'google/gemini-2.5-flash',
]

const INTERVALS = [5, 15, 30, 60, 180]

/** notice — строка о том, что только что произошло. Без неё экран выглядит
 *  одинаково до и после действия, и кажется, что кнопка не сработала. */
function mainScreen(notice?: string): { text: string; keyboard: InlineKeyboard } {
  const run = lastRun()
  const when = run ? new Date(run.started_at).toTimeString().slice(0, 5) : '—'
  const outcome = run
    ? run.error
      ? `упал: ${run.error.slice(0, 60)}`
      : `опубликовано ${run.published}`
    : 'ещё не было'

  const text =
    (notice ? `${notice}\n\n` : '') +
    `📡 <b>Репостер</b>\n\n` +
    `Источники: ${settings.sources.telegram.length} Telegram, ${settings.sources.rss.length} RSS\n` +
    `Модель: <code>${settings.model}</code>\n` +
    `Интервал: ${settings.intervalMinutes} мин\n` +
    `Состояние: ${settings.paused ? '⏸ на паузе' : '▶️ работает'}\n\n` +
    `Последний прогон: ${when} — ${outcome}\n` +
    `В памяти постов: ${seenCount()}`

  const keyboard = new InlineKeyboard()
    .text('Telegram-каналы', 'tg')
    .text('RSS-ленты', 'rss')
    .row()
    .text('Промпт', 'prompt')
    .text('Модель', 'model')
    .row()
    .text('Интервал', 'interval')
    .text(settings.paused ? '▶️ Продолжить' : '⏸ Пауза', 'toggle-pause')
    .row()
    .text('🚀 Прогнать сейчас', 'run')

  return { text, keyboard }
}

function listScreen(kind: 'tg' | 'rss'): { text: string; keyboard: InlineKeyboard } {
  const items = kind === 'tg' ? settings.sources.telegram : settings.sources.rss
  const title = kind === 'tg' ? 'Telegram-каналы' : 'RSS-ленты'

  const text = items.length
    ? `<b>${title}</b>\n\n` + items.map((item, i) => `${i + 1}. <code>${item}</code>`).join('\n')
    : `<b>${title}</b>\n\nПусто. Добавь первый.`

  const keyboard = new InlineKeyboard().text('➕ Добавить', `add-${kind}`)
  items.forEach((_, index) => {
    if (index % 4 === 0) keyboard.row()
    keyboard.text(`🗑 ${index + 1}`, `del-${kind}-${index}`)
  })

  return { text, keyboard: keyboard.row().text('← Назад', 'main') }
}

/** Рисует экран на месте старого сообщения, а не новым. */
async function render(
  ctx: Context,
  screen: { text: string; keyboard: InlineKeyboard },
): Promise<void> {
  try {
    await ctx.editMessageText(screen.text, {
      parse_mode: 'HTML',
      reply_markup: screen.keyboard,
      link_preview_options: { is_disabled: true },
    })
  } catch {
    // Текст не изменился — Telegram отвечает ошибкой, это не проблема.
  }
}

export function startPanel(): void {
  // Бот слушает только владельца. Всё остальное молча игнорируется.
  bot.use(async (ctx, next) => {
    if (String(ctx.from?.id) === env.adminChatId) await next()
  })

  bot.command('start', async (ctx) => {
    const screen = mainScreen()
    await ctx.reply(screen.text, { parse_mode: 'HTML', reply_markup: screen.keyboard })
  })

  bot.callbackQuery('main', async (ctx) => {
    pending = null
    await ctx.answerCallbackQuery()
    await render(ctx, mainScreen())
  })

  for (const kind of ['tg', 'rss'] as const) {
    bot.callbackQuery(kind, async (ctx) => {
      await ctx.answerCallbackQuery()
      await render(ctx, listScreen(kind))
    })

    bot.callbackQuery(`add-${kind}`, async (ctx) => {
      pending = kind
      await ctx.answerCallbackQuery()
      await render(ctx, {
        text:
          kind === 'tg'
            ? 'Пришли имя канала — <code>durov</code> или ссылку на него.\nКанал должен быть публичным.'
            : 'Пришли адрес RSS-ленты.\nОбычно это <code>сайт.ру/rss</code> или <code>/feed</code>.',
        keyboard: new InlineKeyboard().text('← Отмена', kind),
      })
    })

    bot.callbackQuery(new RegExp(`^del-${kind}-(\\d+)$`), async (ctx) => {
      const index = Number(ctx.match![1])
      const list = [...(kind === 'tg' ? settings.sources.telegram : settings.sources.rss)]
      list.splice(index, 1)
      setSetting('sources', {
        ...settings.sources,
        [kind === 'tg' ? 'telegram' : 'rss']: list,
      })
      await ctx.answerCallbackQuery('Удалено')
      await render(ctx, listScreen(kind))
    })
  }

  bot.callbackQuery('prompt', async (ctx) => {
    await ctx.answerCallbackQuery()
    await render(ctx, {
      text: `<b>Промпт редактора</b>\n\n<pre>${settings.rewritePrompt.slice(0, 2500)}</pre>`,
      keyboard: new InlineKeyboard().text('✏️ Изменить', 'edit-prompt').row().text('← Назад', 'main'),
    })
  })

  bot.callbackQuery('edit-prompt', async (ctx) => {
    pending = 'prompt'
    await ctx.answerCallbackQuery()
    await render(ctx, {
      text: 'Пришли новый текст промпта одним сообщением.\nОн полностью заменит текущий.',
      keyboard: new InlineKeyboard().text('← Отмена', 'prompt'),
    })
  })

  bot.callbackQuery('model', async (ctx) => {
    const keyboard = new InlineKeyboard()
    for (const model of MODELS) {
      keyboard.text(`${model === settings.model ? '✅ ' : ''}${model}`, `set-model-${model}`).row()
    }
    await ctx.answerCallbackQuery()
    await render(ctx, {
      text: `<b>Модель</b>\n\nСейчас: <code>${settings.model}</code>\n\nЛюбой slug из каталога OpenRouter.`,
      keyboard: keyboard.text('Ввести вручную', 'edit-model').row().text('← Назад', 'main'),
    })
  })

  bot.callbackQuery(/^set-model-(.+)$/, async (ctx) => {
    setSetting('model', ctx.match![1]!)
    await ctx.answerCallbackQuery('Модель изменена')
    await render(ctx, mainScreen())
  })

  bot.callbackQuery('edit-model', async (ctx) => {
    pending = 'model'
    await ctx.answerCallbackQuery()
    await render(ctx, {
      text: 'Пришли slug модели, например <code>x-ai/grok-4</code>.',
      keyboard: new InlineKeyboard().text('← Отмена', 'model'),
    })
  })

  bot.callbackQuery('interval', async (ctx) => {
    const keyboard = new InlineKeyboard()
    for (const minutes of INTERVALS) {
      keyboard.text(
        `${minutes === settings.intervalMinutes ? '✅ ' : ''}${minutes} мин`,
        `set-interval-${minutes}`,
      )
    }
    await ctx.answerCallbackQuery()
    await render(ctx, {
      text: '<b>Как часто проверять источники</b>',
      keyboard: keyboard.row().text('← Назад', 'main'),
    })
  })

  bot.callbackQuery(/^set-interval-(\d+)$/, async (ctx) => {
    setSetting('intervalMinutes', Number(ctx.match![1]))
    await ctx.answerCallbackQuery('Интервал изменён')
    await render(ctx, mainScreen())
  })

  bot.callbackQuery('toggle-pause', async (ctx) => {
    setSetting('paused', !settings.paused)
    await ctx.answerCallbackQuery(settings.paused ? 'Поставлено на паузу' : 'Работает')
    await render(ctx, mainScreen())
  })

  bot.callbackQuery('run', async (ctx) => {
    await ctx.answerCallbackQuery('Запускаю…')
    await render(ctx, { text: '⏳ Прогон идёт…', keyboard: new InlineKeyboard() })

    const result = await runOnce()

    const notice = result.error
      ? `❌ <b>Прогон упал</b>\n${result.error.slice(0, 200)}`
      : result.published > 0
        ? `✅ <b>Опубликовано: ${result.published}</b>\nПроверено постов: ${result.found}`
        : `✔️ <b>Прогон окончен, публиковать нечего</b>\nПроверено ${result.found} постов — все уже были или не прошли фильтры.`

    await render(ctx, mainScreen(notice))
  })

  // Текстовые сообщения — только как ответ на запрос из панели.
  bot.on('message:text', async (ctx) => {
    if (!pending) return
    const value = ctx.message.text.trim()
    const kind = pending
    pending = null

    if (kind === 'tg' || kind === 'rss') {
      const clean =
        kind === 'tg' ? value.replace(/^@/, '').replace(/^https?:\/\/t\.me\/(s\/)?/, '') : value
      const key = kind === 'tg' ? 'telegram' : 'rss'
      setSetting('sources', {
        ...settings.sources,
        [key]: [...settings.sources[key], clean],
      })
      const screen = listScreen(kind)
      await ctx.reply(screen.text, { parse_mode: 'HTML', reply_markup: screen.keyboard })
      return
    }

    setSetting(kind === 'prompt' ? 'rewritePrompt' : 'model', value)
    const screen = mainScreen()
    await ctx.reply(`✅ Сохранено.\n\n${screen.text}`, {
      parse_mode: 'HTML',
      reply_markup: screen.keyboard,
    })
  })

  bot.catch((error) => log.error('панель', error))

  void bot.start({ onStart: () => log.info('панель запущена, напиши боту /start') })
}
