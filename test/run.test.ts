import { ADMIN, CHANNEL, channelPage, feedPage, fixture, fresh, model, rows, runOnce, setSetting, store, telegram, warmUp, web } from './harness.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const sent = (chat: string | number) => telegram.to(chat).map((call) => call.params['text'] ?? call.params['caption'])

test('первый прогон: всё запоминает, в канал ничего, владельцу — отчёт', async () => {
  fresh()
  setSetting('sources', {
    telegram: ['example_news_demo'],
    rss: ['https://example.org/feed', 'https://example.com/feed'],
  })
  web.set('https://t.me/s/example_news_demo', fixture('channel.html'))
  web.set('https://example.org/feed', fixture('feed.atom.xml'))
  web.set('https://example.com/feed', fixture('feed.rss.xml'))

  await runOnce()

  assert.equal(rows('seen').length, 10)
  assert.deepEqual(sent(CHANNEL), [])
  assert.deepEqual(sent(ADMIN), ['✅ Готово. Запомнил 10 текущих постов, публикую только новые.'])
  assert.equal(model.requests.length, 0)
})

test('дедуп: выходят только новые, от старого к новому, и один раз', async () => {
  fresh()
  await warmUp()
  channelPage([{ n: 1 }, { n: 2 }, { n: 4 }, { n: 3 }])

  await runOnce()
  await runOnce()

  assert.deepEqual(
    sent(CHANNEL).map((text) => text.slice(0, 16)),
    ['Пересказ: Пост 3', 'Пересказ: Пост 4'],
  )
})

test('приоритет: Telegram занимает места раньше свежей ленты', async () => {
  fresh()
  await warmUp()
  // Лента свежее канала: без приоритета она забрала бы все три места.
  channelPage([{ n: 3, minutesAgo: 600 }, { n: 4, minutesAgo: 500 }])
  feedPage(Array.from({ length: 20 }, (_, i) => ({ n: i + 10, minutesAgo: 20 - i })))

  await runOnce()

  const titles = model.requests.map((request) => request.user.split('\n')[1]!.slice(0, 8))
  assert.deepEqual(titles, ['Пост 3. ', 'Пост 4. ', 'Лента 29'])
})

test('старые и короткие отсеиваются и запоминаются', async () => {
  fresh()
  await warmUp()
  channelPage([{ n: 3, minutesAgo: 73 * 60 }, { n: 4, text: 'коротко' }])

  await runOnce()

  assert.deepEqual(sent(CHANNEL), [])
  assert.ok(rows('seen').some((row) => row['id'] === 'tg:chan/3'))
  assert.ok(rows('seen').some((row) => row['id'] === 'tg:chan/4'))
})

test('фото уходит с подписью; длинный текст — следом отдельным сообщением', async () => {
  fresh()
  await warmUp()
  channelPage([{ n: 3, photo: true }])
  await runOnce()
  assert.deepEqual(telegram.to(CHANNEL).map((call) => call.method), ['sendPhoto'])
  assert.match(telegram.to(CHANNEL)[0]!.params['caption'], /^Пересказ: Пост 3/)

  telegram.calls.length = 0
  model.reply = () => 'д'.repeat(1025)
  channelPage([{ n: 4, photo: true }])
  await runOnce()
  assert.deepEqual(telegram.to(CHANNEL).map((call) => call.method), ['sendPhoto', 'sendMessage'])
  assert.equal(telegram.to(CHANNEL)[0]!.params['caption'], undefined)
})

test('публикация отклонена: пост не запомнен и выходит в следующий прогон один раз', async () => {
  fresh()
  await warmUp()
  channelPage([{ n: 3 }])
  telegram.fail.set('sendMessage', { code: 400, description: 'Bad Request: chat not found', chat: CHANNEL })
  await runOnce()
  assert.deepEqual(sent(ADMIN), ['⚠️ Обработано 0 из 1. Подробности в логе.'])
  assert.ok(!rows('seen').some((row) => row['id'] === 'tg:chan/3'))

  telegram.fail.clear()
  telegram.calls.length = 0
  await runOnce()
  await runOnce()
  assert.equal(telegram.to(CHANNEL).length, 1)
})

test('модель отвечает 401: владельцу сообщение, в канал ничего', async () => {
  fresh()
  await warmUp()
  channelPage([{ n: 3 }])
  model.status = 401

  await runOnce()

  assert.deepEqual(sent(ADMIN), ['⚠️ Обработано 0 из 1. Подробности в логе.'])
  assert.deepEqual(sent(CHANNEL), [])
})

test('холостой прогон ничего не запоминает и владельцу не пишет', async () => {
  fresh()
  await warmUp()
  channelPage([{ n: 3 }, { n: 4, text: 'коротко' }])
  // Лишнее в очереди одобрения холостой прогон тоже не выбрасывает.
  for (const post_id of ['a', 'b']) {
    store.enqueue({ post_id, source: 's', text: 't', file_id: null, media_kind: null })
  }
  setSetting('queueMaxSize', 1)
  const before = { seen: rows('seen'), queue: rows('queue'), runs: rows('runs') }

  await runOnce(true)
  await runOnce(true)

  assert.deepEqual({ seen: rows('seen'), queue: rows('queue'), runs: rows('runs') }, before)
  assert.deepEqual(telegram.calls, [])
  // Повторный прогон переписывает тот же пост заново.
  assert.equal(model.requests.length, 2)
})

test('холостой прогон не пишет владельцу и при сбое модели', async () => {
  fresh()
  await warmUp()
  channelPage([{ n: 3 }])
  model.status = 500

  await runOnce(true)

  assert.deepEqual(telegram.calls, [])
})

test('первый прогон запоминает бэклог даже холостым', async () => {
  fresh()

  await runOnce(true)

  assert.equal(rows('seen').length, 3)
  assert.deepEqual(telegram.calls, [])
})

test('язык постов прописан в промпте', async () => {
  fresh()
  await warmUp()
  channelPage([{ n: 3 }])

  await runOnce()

  assert.match(model.requests[0]!.system, /Пиши на русском языке, даже если оригинал на другом/)
})
