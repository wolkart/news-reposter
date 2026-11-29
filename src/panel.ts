import { setTimeout as sleep } from 'node:timers/promises'
import { GrammyError, InlineKeyboard } from 'grammy'
import type { Context } from 'grammy'
import { env } from './env.ts'
import { inConflict, noteConflict } from './conflict.ts'
import { log } from './log.ts'
import { resolved, settings, setSetting } from './settings.ts'
import { getQueued, lastRun, markSeen, pruneQueue, queueSize, seenCount, takeQueued } from './store.ts'
import { bot, notifyAdmin, publishByFileId } from './telegram-api.ts'
import { escapeHtml } from './html.ts'
import { isRunning, runOnce, type RunResult } from './run.ts'
import { checkKey, type KeyCheck } from './llm.ts'
import { PROVIDERS, getProvider } from './providers.ts'
import { discoverFeed, readRss } from './sources/rss.ts'
import { readTelegram } from './sources/telegram.ts'
import type { Post } from './types.ts'

/**
 * Панель настроек. Одно сообщение, которое редактируется на месте, —
 * иначе чат превращается в кашу и ощущение продукта пропадает.
 *
 * Заменяет собой config-файл: клиенту не нужно заходить в код.
 */

/** Чего ждём от следующего текстового сообщения. null — ничего. */
let pending: 'tg' | 'rss' | 'prompt' | 'model' | 'channel' | 'key' | null = null

/** Ключ показываем только огрызком: полностью он не всплывает нигде. */
function mask(secret: string): string {
  if (!secret) return 'не задан'
  return secret.length <= 12 ? '••••' : `${secret.slice(0, 10)}…${secret.slice(-4)}`
}

const INTERVALS = [5, 15, 30, 60, 180]

/** Строка над главным экраном после того, как прислали ключ. */
function keyNotice(key: string, check: KeyCheck): string {
  if (check.ok) return `🔑 Ключ сохранён: <code>${escapeHtml(mask(key))}</code>`

  const label = escapeHtml(getProvider(settings.provider).label)
  if (check.reason === 'offline') return `❌ Нет связи с ${label} — ключ не сохранил. Попробуй позже.`
  if (check.status === 0 || check.status === 401 || check.status === 403) {
    return '❌ Ключ не принят и не сохранён: проверьте, что скопировали ключ целиком.'
  }
  // Лимит запросов или сбой у провайдера — ключ тут ни при чём, так и говорим.
  return `❌ Ключ не сохранён. ${label} ответил ${check.status}: ${escapeHtml(check.detail)}`
}

/** notice — строка о том, что только что произошло. Без неё экран выглядит
 *  одинаково до и после действия, и кажется, что кнопка не сработала. */
function mainScreen(notice?: string): { text: string; keyboard: InlineKeyboard } {
  const run = lastRun()
  const when = run ? new Date(run.started_at).toTimeString().slice(0, 5) : '—'
  const outcome = run
    ? run.error
      ? `упал: ${escapeHtml(run.error.slice(0, 60))}`
      : `опубликовано ${run.published}`
    : 'ещё не было'

  // Пока не заданы канал и ключ, работать не с чем — говорим об этом первым делом.
  const gaps: string[] = []
  if (!resolved.targetChannel) gaps.push('канал')
  if (!resolved.apiKey) gaps.push('ключ модели')
  const warning = gaps.length > 0 ? `⚠️ <b>Не хватает: ${gaps.join(', ')}</b>\nБез этого прогоны не пойдут.\n\n` : ''

  const text =
    (notice ? `${notice}\n\n` : '') +
    warning +
    `📡 <b>Репостер</b>\n\n` +
    `Канал: ${escapeHtml(resolved.targetChannel || '—')}\n` +
    `Источники: ${settings.sources.telegram.length} Telegram, ${settings.sources.rss.length} RSS\n` +
    `Модель: <code>${escapeHtml(settings.model)}</code> · ${escapeHtml(getProvider(settings.provider).label)}\n` +
    `Интервал: ${settings.intervalMinutes} мин, до ${settings.maxPostsPerRun} постов за раз\n` +
    `Публикация: ${settings.autopost ? '⚡️ сразу' : '✋ с одобрения'}\n` +
    `Состояние: ${settings.paused ? '⏸ на паузе' : '▶️ работает'}\n\n` +
    `Последний прогон: ${when} — ${outcome}\n` +
    `В памяти постов: ${seenCount()}` +
    (queueSize() > 0 ? `\nЖдут одобрения: ${queueSize()}` : '')

  const keyboard = new InlineKeyboard()
    .text('Telegram-каналы', 'tg')
    .text('RSS-ленты', 'rss')
    .row()
    .text('Промпт', 'prompt')
    .text('Модель', 'model')
    .row()
    .text('📢 Канал', 'channel')
    .text('🔑 Ключ', 'key')
    .row()
    .text('Интервал', 'interval')
    .text('Сколько за раз', 'batch')
    .row()
    .text(settings.autopost ? '✋ Спрашивать перед публикацией' : '⚡️ Публиковать сразу', 'toggle-autopost')
    .row()
    .text('Очередь', 'queue')
    .text(settings.paused ? '▶️ Продолжить' : '⏸ Пауза', 'toggle-pause')
    .row()
    .text('🚀 Прогнать сейчас', 'run')

  return { text, keyboard }
}

function listScreen(kind: 'tg' | 'rss'): { text: string; keyboard: InlineKeyboard } {
  const items = kind === 'tg' ? settings.sources.telegram : settings.sources.rss
  const title = kind === 'tg' ? 'Telegram-каналы' : 'RSS-ленты'

  const text = items.length
    ? `<b>${title}</b>\n\n` + items.map((item, i) => `${i + 1}. <code>${escapeHtml(item)}</code>`).join('\n')
    : `<b>${title}</b>\n\nПусто. Добавь первый.`

  const keyboard = new InlineKeyboard().text('➕ Добавить', `add-${kind}`)
  items.forEach((_, index) => {
    if (index % 4 === 0) keyboard.row()
    keyboard.text(`🗑 ${index + 1}`, `del-${kind}-${index}`)
  })

  return { text, keyboard: keyboard.row().text('← Назад', 'main') }
}

/** Итог прогона, запущенного кнопкой. */
function runNotice(result: RunResult): string {
  if (result.error) return `❌ <b>Прогон упал</b>\n${escapeHtml(result.error.slice(0, 200))}`
  if (result.published > 0) {
    return `✅ <b>Опубликовано: ${result.published}</b>\nПроверено постов: ${result.found}`
  }
  return `✔️ <b>Прогон окончен, публиковать нечего</b>\nПроверено ${result.found} постов — все уже были или не прошли фильтры.`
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
  } catch (error) {
    // Текст не изменился — Telegram отвечает ошибкой, это не проблема.
    if (error instanceof GrammyError && error.description.includes('message is not modified')) return

    // Всё прочее глотать нельзя: для владельца кнопка просто «не работает».
    const message = error instanceof Error ? error.message : String(error)
    log.error('отрисовка панели', error)
    await notifyAdmin(`⚠️ Не смог обновить панель: ${message}`)
  }
}

/**
 * Опрос Telegram. Тот же бот, запущенный где-то ещё, — это отказ Conflict:
 * grammY на нём бросает, и без перехвата процесс падал бы по кругу, а владелец
 * не знал бы ничего. Отправлять сообщения при конфликте Telegram разрешает.
 */
async function poll(conflictRetryMs: number): Promise<void> {
  for (;;) {
    try {
      await bot.start({ onStart: () => log.info('панель запущена, напиши боту /start') })
      return
    } catch (error) {
      if (!(error instanceof GrammyError) || error.error_code !== 409) throw error

      log.error('бот уже запущен в другом месте, пробую снова позже', error)
      // Пауза длиной в три попытки: живая вторая копия сталкивается с нами раз
      // в две, и более короткая пауза кончалась бы между отказами.
      // Одно сообщение на конфликт, а не на каждую попытку: иначе раз в минуту.
      if (noteConflict(conflictRetryMs * 3)) {
        await notifyAdmin(
          '⚠️ Этот бот уже запущен в другом месте. Остановите второй запуск — пока он работает, этот не получает нажатия. Посты не публикую, пока работает другая копия.',
        )
      }
      await sleep(conflictRetryMs)
    }
  }
}

export function startPanel(conflictRetryMs = 60_000): void {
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
            : 'Пришли адрес сайта — просто <code>techcrunch.com</code>.\n\n' +
              'Ленту найду сам. Если знаешь точный адрес ленты, можно и его.',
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
      text: `<b>Промпт редактора</b>\n\n<pre>${escapeHtml(settings.rewritePrompt.slice(0, 2500))}</pre>`,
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
    for (const model of getProvider(settings.provider).models) {
      keyboard.text(`${model === settings.model ? '✅ ' : ''}${model}`, `set-model-${model}`).row()
    }
    await ctx.answerCallbackQuery()
    await render(ctx, {
      text: `<b>Модель</b>\n\nСейчас: <code>${escapeHtml(settings.model)}</code>\n\nЛюбой slug из каталога OpenRouter.`,
      keyboard: keyboard.text('Ввести вручную', 'edit-model').row().text('🔀 Сменить провайдера', 'provider').row().text('← Назад', 'main'),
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

  bot.callbackQuery('channel', async (ctx) => {
    await ctx.answerCallbackQuery()
    await render(ctx, {
      text:
        `<b>Канал для публикации</b>\n\nСейчас: ${escapeHtml(resolved.targetChannel || 'не задан')}` +
        (resolved.channelLocked ? '\n\n🔒 Задан в .env, кнопкой не меняется.' : ''),
      keyboard: resolved.channelLocked
        ? new InlineKeyboard().text('← Назад', 'main')
        : new InlineKeyboard().text('✏️ Изменить', 'edit-channel').row().text('← Назад', 'main'),
    })
  })

  bot.callbackQuery('edit-channel', async (ctx) => {
    pending = 'channel'
    await ctx.answerCallbackQuery()
    await render(ctx, {
      text:
        'Пришли адрес канала — <code>@my_channel</code>.\n\n' +
        'Бот должен быть добавлен в него администратором с правом публикации.',
      keyboard: new InlineKeyboard().text('← Отмена', 'channel'),
    })
  })

  bot.callbackQuery('key', async (ctx) => {
    await ctx.answerCallbackQuery()
    await render(ctx, {
      text:
        `<b>Ключ · ${escapeHtml(getProvider(settings.provider).label)}</b>\n\nСейчас: <code>${escapeHtml(mask(resolved.apiKey))}</code>` +
        (resolved.keyLocked ? '\n\n🔒 Задан в .env, кнопкой не меняется.' : ''),
      keyboard: resolved.keyLocked
        ? new InlineKeyboard().text('🔍 Проверить', 'check-key').row().text('← Назад', 'main')
        : new InlineKeyboard()
            .text('🔍 Проверить', 'check-key')
            .text('✏️ Изменить', 'edit-key')
            .row()
            .text('← Назад', 'main'),
    })
  })

  bot.callbackQuery('check-key', async (ctx) => {
    if (!resolved.apiKey) {
      await ctx.answerCallbackQuery()
      await ctx.reply('❌ ключ не задан')
      return
    }

    await ctx.answerCallbackQuery('Проверяю…')
    const check = await checkKey(resolved.apiKey)
    const label = getProvider(settings.provider).label
    await ctx.reply(
      check.ok
        ? `✅ Ключ принят, ${label} отвечает`
        : check.reason === 'offline'
          ? `❌ Не смог проверить: ${check.detail}`
          : `❌ ${check.status || 'ключ'}: ${check.detail}`,
    )
  })

  bot.callbackQuery('edit-key', async (ctx) => {
    pending = 'key'
    await ctx.answerCallbackQuery()
    await render(ctx, {
      text:
        `Пришли ключ с <a href="${getProvider(settings.provider).keysUrl}">${escapeHtml(getProvider(settings.provider).keysUrl)}</a>.\n\n` +
        '🔒 Сообщение с ключом я удалю сразу после сохранения, чтобы он не остался в переписке.\n\n' +
        'Совет: выпусти ключ с лимитом трат — если утечёт, ущерб будет ограничен суммой.',
      keyboard: new InlineKeyboard().text('← Отмена', 'key'),
    })
  })

  bot.callbackQuery('batch', async (ctx) => {
    const keyboard = new InlineKeyboard()
    for (const count of [1, 2, 3, 5, 10]) {
      keyboard.text(
        `${count === settings.maxPostsPerRun ? '✅ ' : ''}${count}`,
        `set-batch-${count}`,
      )
    }
    await ctx.answerCallbackQuery()
    await render(ctx, {
      text:
        `<b>Сколько постов за один прогон</b>\n\n` +
        `Сейчас: <b>${settings.maxPostsPerRun}</b>. Остальное подождёт следующего.\n\n` +
        `Ограничение защищает канал от заливки десятком постов разом.\n\n` +
        `Telegram-каналы забирают эти места первыми, RSS добирает остаток — ` +
        `иначе болтливая лента вытеснила бы каналы совсем.`,
      keyboard: keyboard.row().text('← Назад', 'main'),
    })
  })

  bot.callbackQuery(/^set-batch-(\d+)$/, async (ctx) => {
    setSetting('maxPostsPerRun', Number(ctx.match![1]))
    await ctx.answerCallbackQuery('Изменено')
    await render(ctx, mainScreen())
  })

  bot.callbackQuery('provider', async (ctx) => {
    const keyboard = new InlineKeyboard()
    for (const provider of PROVIDERS) {
      const hasKey = Boolean(
        env.providerKeys?.[provider.id] ?? settings.providerKeys[provider.id],
      )
      keyboard
        .text(
          `${provider.id === settings.provider ? '✅ ' : ''}${provider.label}${hasKey ? '' : ' 🔑'}`,
          `set-provider-${provider.id}`,
        )
        .row()
    }
    await ctx.answerCallbackQuery()
    await render(ctx, {
      text:
        `<b>Провайдер моделей</b>\n\nСейчас: ${escapeHtml(getProvider(settings.provider).label)}\n\n` +
        PROVIDERS.filter((provider) => provider.hint)
          .map((provider) => `<b>${escapeHtml(provider.label)}</b> — ${escapeHtml(provider.hint!)}`)
          .join('\n') +
        `\n\n🔑 — ключ ещё не задан.`,
      keyboard: keyboard.text('← Назад', 'main'),
    })
  })

  bot.callbackQuery(/^set-provider-(.+)$/, async (ctx) => {
    const provider = getProvider(ctx.match![1]!)
    setSetting('provider', provider.id)
    // У каждого провайдера свои имена моделей — переключаем на его первую.
    if (!provider.models.includes(settings.model)) setSetting('model', provider.models[0]!)
    await ctx.answerCallbackQuery(`Теперь ${provider.label}`)
    await render(ctx, mainScreen(resolved.apiKey ? undefined : `🔑 Задай ключ для ${provider.label}`))
  })

  bot.callbackQuery('queue', async (ctx) => {
    const keyboard = new InlineKeyboard()
    for (const hours of [6, 12, 24, 48]) {
      keyboard.text(
        `${hours === settings.queueMaxAgeHours ? '✅ ' : ''}${hours} ч`,
        `set-queue-age-${hours}`,
      )
    }
    keyboard.row()
    for (const size of [5, 10, 20, 50]) {
      keyboard.text(`${size === settings.queueMaxSize ? '✅ ' : ''}${size} шт`, `set-queue-size-${size}`)
    }
    await ctx.answerCallbackQuery()
    await render(ctx, {
      text:
        `<b>Очередь на одобрение</b>\n\n` +
        `Сейчас в очереди: ${queueSize()}\n\n` +
        `Пост, на который не ответили за <b>${settings.queueMaxAgeHours} ч</b>, уходит сам.\n` +
        `Больше <b>${settings.queueMaxSize}</b> в очереди не копится — старые вылетают.\n\n` +
        `Верхний ряд — срок, нижний — потолок.`,
      keyboard: keyboard.row().text('🗑 Очистить сейчас', 'queue-clear').row().text('← Назад', 'main'),
    })
  })

  bot.callbackQuery(/^set-queue-age-(\d+)$/, async (ctx) => {
    setSetting('queueMaxAgeHours', Number(ctx.match![1]))
    await ctx.answerCallbackQuery('Срок изменён')
    await render(ctx, mainScreen())
  })

  bot.callbackQuery(/^set-queue-size-(\d+)$/, async (ctx) => {
    setSetting('queueMaxSize', Number(ctx.match![1]))
    await ctx.answerCallbackQuery('Потолок изменён')
    await render(ctx, mainScreen())
  })

  bot.callbackQuery('queue-clear', async (ctx) => {
    const removed = pruneQueue(0, 0, true)
    await ctx.answerCallbackQuery(`Выброшено: ${removed}`)
    await render(ctx, mainScreen(`🗑 Очередь очищена: ${removed} постов`))
  })

  bot.callbackQuery('toggle-autopost', async (ctx) => {
    setSetting('autopost', !settings.autopost)
    await ctx.answerCallbackQuery(
      settings.autopost ? 'Публикую сразу' : 'Буду спрашивать перед публикацией',
    )
    await render(ctx, mainScreen())
  })

  // --- Одобрение постов ---

  bot.callbackQuery(/^ok-(\d+)$/, async (ctx) => {
    const id = Number(ctx.match![1])
    // Только читаем: убери пост из очереди сейчас — и сбой публикации потеряет его.
    const item = getQueued(id)
    if (!item) {
      await ctx.answerCallbackQuery('Этот пост уже обработан')
      await ctx.editMessageReplyMarkup({ reply_markup: undefined })
      return
    }

    try {
      await publishByFileId(item.text, item.file_id, item.media_kind)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log.error('публикация из очереди', error)
      await ctx.answerCallbackQuery('Не вышло')
      await ctx.reply(`❌ Не смог опубликовать: ${message}`)
      return
    }

    // Пост уже в канале. Не перерисуется кнопка — из очереди убрать всё равно
    // надо, иначе повторное нажатие опубликует его второй раз.
    try {
      await ctx.answerCallbackQuery('Опубликовано')
      await ctx.editMessageReplyMarkup({
        reply_markup: new InlineKeyboard().text('✅ Опубликовано', 'noop'),
      })
    } finally {
      takeQueued(id)
    }
  })

  bot.callbackQuery(/^no-(\d+)$/, async (ctx) => {
    takeQueued(Number(ctx.match![1]))
    await ctx.answerCallbackQuery('Пропущено')
    await ctx.editMessageReplyMarkup({
      reply_markup: new InlineKeyboard().text('🗑 Пропущено', 'noop'),
    })
  })

  bot.callbackQuery('noop', (ctx) => ctx.answerCallbackQuery())

  bot.callbackQuery('toggle-pause', async (ctx) => {
    setSetting('paused', !settings.paused)
    await ctx.answerCallbackQuery(settings.paused ? 'Поставлено на паузу' : 'Работает')
    await render(ctx, mainScreen())
  })

  bot.callbackQuery('run', async (ctx) => {
    if (inConflict()) {
      await ctx.answerCallbackQuery('⏸ Не публикую, пока работает другая копия')
      return
    }

    if (isRunning()) {
      await ctx.answerCallbackQuery('⏳ Прогон уже идёт — дождись итога')
      return
    }

    // Итога не ждём внутри обработчика: бот разбирает нажатия по одному, и до
    // конца прогона панель не отвечала бы ни на что, в том числе «уже идёт».
    const running = runOnce()
    await ctx.answerCallbackQuery('Запускаю…')
    await render(ctx, { text: '⏳ Прогон идёт…', keyboard: new InlineKeyboard() })

    void running
      .then((result) => render(ctx, mainScreen(runNotice(result))))
      .catch((error) => log.error('прогон из панели', error))
  })

  // Текстовые сообщения — только как ответ на запрос из панели.
  bot.on('message:text', async (ctx) => {
    if (!pending) return
    const value = ctx.message.text.trim()
    const kind = pending
    pending = null

    // Ключ стираем из переписки сразу: это единственное место, где он реально
    // мог бы утечь — на серверах Telegram история хранится вечно.
    if (kind === 'key') {
      // Удаляем до проверки: она идёт по сети и может не дождаться ответа,
      // а непринятый ключ в переписке не безопаснее принятого.
      try {
        await ctx.api.deleteMessage(ctx.chat.id, ctx.message.message_id)
      } catch {
        await ctx.reply('⚠️ Не смог удалить сообщение с ключом — сотри его вручную.')
      }
      // Проверяем до сохранения: обрезанный или чужой ключ иначе молча лёг бы
      // в базу, а узнал бы владелец об этом по тишине в канале.
      const check = await checkKey(value)
      if (check.ok) setSetting('providerKeys', { ...settings.providerKeys, [settings.provider]: value })
      const screen = mainScreen(keyNotice(value, check))
      await ctx.reply(screen.text, { parse_mode: 'HTML', reply_markup: screen.keyboard })
      return
    }

    if (kind === 'channel') {
      const channel = value.startsWith('@') || value.startsWith('-') ? value : `@${value}`
      setSetting('targetChannel', channel)
      const screen = mainScreen(`📢 Канал: ${escapeHtml(channel)}`)
      await ctx.reply(screen.text, { parse_mode: 'HTML', reply_markup: screen.keyboard })
      return
    }

    if (kind === 'tg' || kind === 'rss') {
      const waiting = await ctx.reply('⏳ Проверяю…')

      // Проверяем источник сразу, а не на первом прогоне: иначе человек
      // добавит опечатку и узнает об этом через полчаса тишины.
      let address: string
      let found: Post[]
      try {
        if (kind === 'tg') {
          address = value.replace(/^@/, '').replace(/^https?:\/\/t\.me\/(s\/)?/, '')
          found = await readTelegram(address)
        } else {
          address = await discoverFeed(value)
          found = await readRss(address)
        }
        if (found.length === 0) throw new Error('постов не нашлось')
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        await ctx.api.editMessageText(
          ctx.chat.id,
          waiting.message_id,
          `❌ Не вышло: ${escapeHtml(reason)}\n\n` +
            (kind === 'tg'
              ? 'Проверь имя канала. Он должен быть публичным.'
              : 'Проверь адрес сайта. Ленты может не быть вовсе.'),
          { parse_mode: 'HTML' },
        )
        return
      }

      const key = kind === 'tg' ? 'telegram' : 'rss'
      if (settings.sources[key].includes(address)) {
        await ctx.api.editMessageText(ctx.chat.id, waiting.message_id, 'Такой источник уже добавлен.')
        return
      }

      // Уже лежащее в источнике — архив: без отметки он за трое суток ушёл бы
      // в канал. Пустую память не трогаем: первый прогон запомнит всё сам, а
      // отметка здесь отменила бы его вместе с сообщением «Готово» владельцу.
      if (seenCount() > 0) {
        for (const post of found) markSeen(post)
      }

      setSetting('sources', { ...settings.sources, [key]: [...settings.sources[key], address] })

      await ctx.api.editMessageText(
        ctx.chat.id,
        waiting.message_id,
        `✅ Добавлено: <code>${escapeHtml(address)}</code>\nНашёл ${found.length} постов.`,
        { parse_mode: 'HTML' },
      )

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

  void poll(conflictRetryMs)
}
