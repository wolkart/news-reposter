import { log } from './log.ts'
import { resolved, settings } from './settings.ts'
import { isSeen, markSeen, pruneQueue, seenCount, startRun } from './store.ts'
import { readTelegram } from './sources/telegram.ts'
import { readRss } from './sources/rss.ts'
import { InlineKeyboard } from 'grammy'
import { rewrite } from './llm.ts'
import { resolveImage } from './image.ts'
import { enrich } from './article.ts'
import { notifyAdmin, publish, sendPreview } from './telegram-api.ts'
import { enqueue, setQueuedFile, takeQueued } from './store.ts'
import type { Media, Post } from './types.ts'

/** Читает все источники параллельно. Упавший источник не роняет прогон. */
async function collect(): Promise<Post[]> {
  const jobs = [
    ...settings.sources.telegram.map((channel) => ({
      label: `tg:${channel}`,
      run: () => readTelegram(channel),
    })),
    ...settings.sources.rss.map((feed) => ({
      label: `rss:${new URL(feed).hostname}`,
      run: () => readRss(feed),
    })),
  ]

  const results = await Promise.allSettled(jobs.map((job) => job.run()))
  const posts: Post[] = []

  results.forEach((result, index) => {
    const label = jobs[index]!.label
    if (result.status === 'fulfilled') {
      log.info(`  ${label}: ${result.value.length}`)
      posts.push(...result.value)
    } else {
      log.error(`  ${label}`, result.reason)
    }
  })

  return posts
}

/** Хватает ли материала, чтобы переписывать, а не выдумывать. */
function hasEnoughText(post: Post): boolean {
  return `${post.title ?? ''} ${post.text}`.trim().length >= settings.minTextChars
}

/**
 * Кладёт пост в очередь и показывает его админу с кнопками.
 * Строку в очереди создаём до отправки: её id нужен для callback_data кнопок.
 */
async function queueForApproval(post: Post, text: string, media: Media | null): Promise<void> {
  const id = enqueue({
    post_id: post.id,
    source: post.source,
    text,
    file_id: null,
    media_kind: null,
  })

  const keyboard = new InlineKeyboard()
    .text('✅ Опубликовать', `ok-${id}`)
    .text('🗑 Пропустить', `no-${id}`)

  try {
    const { fileId, kind } = await sendPreview(text, media, post.source, keyboard)
    setQueuedFile(id, fileId, kind)
  } catch (error) {
    // Превью не ушло — строка в очереди осталась бы сиротой: одобрить её
    // нечем, сообщения с кнопками не существует. Убираем и пробрасываем
    // выше, чтобы пост не пометился обработанным и повторился.
    takeQueued(id)
    throw error
  }
}

export type RunResult = { found: number; published: number; error?: string }

export async function runOnce(dryRun = false): Promise<RunResult> {
  const finish = startRun()
  let published = 0
  let fresh: Post[] = []

  try {
    // Без этих двух работать не с чем. Сообщаем внятно, а не падаем на 401.
    const gaps: string[] = []
    if (!resolved.openrouterKey) gaps.push('ключ OpenRouter')
    if (!resolved.targetChannel) gaps.push('канал для публикации')
    if (gaps.length > 0) {
      const message = `Не задано: ${gaps.join(' и ')}. Открой панель бота и заполни.`
      log.error(message)
      finish(0, 0, message)
      return { found: 0, published: 0, error: message }
    }

    // Чистим протухшее в очереди одобрения, иначе она растёт без предела.
    const dropped = pruneQueue(settings.queueMaxAgeHours, settings.queueMaxSize)
    if (dropped > 0) log.info(`из очереди одобрения выброшено ${dropped} (истёк срок или переполнение)`)

    log.step(1, 4, `читаю источники (${settings.sources.telegram.length} tg, ${settings.sources.rss.length} rss)`)
    const posts = await collect()

    // Первый прогон: база пустая, значит перед нами весь бэклог источников.
    // Помечаем его прочитанным и ничего не публикуем — иначе канал зальёт архивом.
    if (seenCount() === 0 && posts.length > 0) {
      for (const post of posts) markSeen(post)
      log.info(`первый прогон: запомнил ${posts.length} постов, публикация начнётся со следующего`)
      finish(posts.length, 0)
      if (!dryRun) {
        await notifyAdmin(`✅ Готово. Запомнил ${posts.length} текущих постов, публикую только новые.`)
      }
      return { found: posts.length, published: 0 }
    }

    const cutoff = Date.now() - settings.maxAgeHours * 3600_000
    const unseen = posts.filter((post) => !isSeen(post.id))

    // Слишком старые и слишком короткие помечаем прочитанными, чтобы не
    // перепроверять их в каждом прогоне до конца времён.
    let skipped = 0
    const candidates: Post[] = []
    for (const post of unseen) {
      if (post.publishedAt.getTime() < cutoff || !hasEnoughText(post)) {
        markSeen(post)
        skipped += 1
      } else {
        candidates.push(post)
      }
    }

    log.step(2, 4, `всего ${posts.length}, новых ${unseen.length}, отсеяно ${skipped}, в базе ${seenCount()}`)

    // Telegram — суть продукта, RSS — добавка. Без приоритета болтливая лента
    // забирает все слоты: TechCrunch даёт ~20 новостей в день, живой канал 2-3,
    // и в тройку самых свежих Telegram не попадёт почти никогда.
    const byDate = (a: Post, b: Post) => b.publishedAt.getTime() - a.publishedAt.getTime()
    const fromTelegram = candidates.filter((post) => post.id.startsWith('tg:')).sort(byDate)
    const fromRss = candidates.filter((post) => !post.id.startsWith('tg:')).sort(byDate)

    fresh = [...fromTelegram, ...fromRss]
      .slice(0, settings.maxPostsPerRun)
      .sort((a, b) => a.publishedAt.getTime() - b.publishedAt.getTime())

    if (fromTelegram.length > 0 && fromRss.length > 0) {
      const taken = fresh.filter((post) => post.id.startsWith('tg:')).length
      log.info(`  приоритет: ${taken} из Telegram, ${fresh.length - taken} из RSS`)
    }

    if (fresh.length === 0) {
      log.info('новых к публикации нет')
      finish(posts.length, 0)
      return { found: posts.length, published: 0 }
    }

    log.step(3, 4, `новых к публикации: ${fresh.length}`)

    for (const [index, post] of fresh.entries()) {
      const tag = `${index + 1}/${fresh.length} ${post.id}`
      try {
        // Лента дала огрызок — идём на страницу и дочитываем статью целиком.
        if (settings.enrichBelowChars > 0) {
          post.text = await enrich(post.text, post.url, settings.enrichBelowChars)
        }

        const text = await rewrite(post)
        const media = await resolveImage(post, settings.imageChain)
        const what = media ? `${media.kind}/${media.origin}` : 'без медиа'

        if (dryRun) {
          log.info(`  ${tag} [dry] ${what}`)
          console.log(`\n--- ${post.source} ---\n${text}\n`)
        } else if (settings.autopost) {
          await publish(text, media)
          log.info(`  ${tag} ✓ ${what}`)
        } else {
          await queueForApproval(post, text, media)
          log.info(`  ${tag} → на одобрение (${what})`)
        }

        // Помечаем только после успеха: упало — попробуем в следующий прогон.
        markSeen(post)
        published += 1
      } catch (error) {
        log.error(`  ${tag}`, error)
      }
    }

    const verb = settings.autopost || dryRun ? 'опубликовано' : 'отправлено на одобрение'
    log.step(4, 4, `${verb} ${published} из ${fresh.length}`)
    finish(posts.length, published)

    if (!dryRun && published < fresh.length) {
      await notifyAdmin(`⚠️ Обработано ${published} из ${fresh.length}. Подробности в логе.`)
    }

    return { found: posts.length, published }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log.error('прогон упал', error)
    finish(fresh.length, published, message)
    if (!dryRun) await notifyAdmin(`❌ Прогон упал\n\n${message}`)
    return { found: 0, published, error: message }
  }
}
