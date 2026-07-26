import { log } from './log.ts'
import { settings } from './settings.ts'
import { isSeen, markSeen, seenCount, startRun } from './store.ts'
import { readTelegram } from './sources/telegram.ts'
import { readRss } from './sources/rss.ts'
import { rewrite } from './llm.ts'
import { resolveImage } from './image.ts'
import { notifyAdmin, publish } from './telegram-api.ts'
import type { Post } from './types.ts'

const dryRun = process.argv.includes('--dry')
const loop = process.argv.includes('--loop')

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

async function runOnce(): Promise<void> {
  const finish = startRun()
  let published = 0
  let fresh: Post[] = []

  try {
    log.step(1, 4, `читаю источники (${settings.sources.telegram.length} tg, ${settings.sources.rss.length} rss)`)
    const posts = await collect()

    // Первый прогон: база пустая, значит перед нами весь бэклог источников.
    // Помечаем его прочитанным и ничего не публикуем — иначе канал зальёт архивом.
    if (seenCount() === 0 && posts.length > 0) {
      for (const post of posts) markSeen(post)
      log.info(`первый прогон: запомнил ${posts.length} постов, публикация начнётся со следующего`)
      finish(posts.length, 0)
      if (!dryRun) {
        await notifyAdmin(`✅ Установка завершена. Запомнил ${posts.length} текущих постов, публикую только новые.`)
      }
      return
    }

    const cutoff = Date.now() - settings.maxAgeHours * 3600_000
    const unseen = posts.filter((post) => !isSeen(post.id))

    // Слишком старые и слишком короткие помечаем прочитанными, чтобы не
    // перепроверять их в каждом прогоне до конца времён.
    const skipped: string[] = []
    const candidates: Post[] = []
    for (const post of unseen) {
      if (post.publishedAt.getTime() < cutoff) {
        markSeen(post)
        skipped.push('старый')
      } else if (!hasEnoughText(post)) {
        markSeen(post)
        skipped.push('коротко')
      } else {
        candidates.push(post)
      }
    }

    log.step(2, 4, `всего ${posts.length}, новых ${unseen.length}, отсеяно ${skipped.length}, в базе ${seenCount()}`)

    fresh = candidates
      .sort((a, b) => a.publishedAt.getTime() - b.publishedAt.getTime())
      .slice(-settings.maxPostsPerRun)

    if (fresh.length === 0) {
      log.info('новых к публикации нет')
      finish(posts.length, 0)
      return
    }

    log.step(3, 4, `новых к публикации: ${fresh.length}`)

    for (const [index, post] of fresh.entries()) {
      const tag = `${index + 1}/${fresh.length} ${post.id}`
      try {
        const text = await rewrite(post)
        const media = await resolveImage(post, settings.imageChain)

        if (dryRun) {
          log.info(`  ${tag} [dry] ${media ? `${media.kind}/${media.origin}` : 'без медиа'}`)
          console.log(`\n--- ${post.source} ---\n${text}\n`)
        } else {
          await publish(text, media)
          log.info(`  ${tag} ✓ ${media ? `${media.kind}/${media.origin}` : 'текстом'}`)
        }

        // Помечаем только после успеха: упало — попробуем в следующий прогон.
        markSeen(post)
        published += 1
      } catch (error) {
        log.error(`  ${tag}`, error)
      }
    }

    log.step(4, 4, `опубликовано ${published} из ${fresh.length}`)
    finish(posts.length, published)

    if (!dryRun && published < fresh.length) {
      await notifyAdmin(`⚠️ Прогон: опубликовано ${published} из ${fresh.length}. Подробности в логе.`)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log.error('прогон упал', error)
    finish(fresh.length, published, message)
    if (!dryRun) await notifyAdmin(`❌ Прогон упал\n\n${message}`)
  }
}

if (loop) {
  log.info(`режим loop: каждые ${settings.intervalMinutes} мин`)
  await runOnce()
  setInterval(() => void runOnce(), settings.intervalMinutes * 60_000)
} else {
  await runOnce()
  process.exit(0)
}
