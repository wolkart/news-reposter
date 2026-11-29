import { ADMIN, CHANNEL, channelPage, feedPage, fresh, model, rows, runOnce, telegram, warmUp, web } from './harness.ts'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

const published = () => telegram.to(CHANNEL).map((call) => String(call.params['text']).slice(0, 16))
const channelDown = () => web.delete('https://t.me/s/chan')

test('источник не ответил на первом прогоне и ожил: архив только запоминается', async () => {
  fresh()
  channelDown()
  await warmUp()

  channelPage([{ n: 1 }, { n: 2 }])
  await runOnce()

  assert.deepEqual(telegram.to(CHANNEL), [])
  assert.deepEqual(telegram.to(ADMIN), [])
  assert.equal(model.requests.length, 0)
  assert.equal(rows('seen').length, 3)

  // Со второго чтения источник обычный.
  channelPage([{ n: 1 }, { n: 2 }, { n: 3 }])
  await runOnce()
  assert.deepEqual(published(), ['Пересказ: Пост 3'])
})

test('холостой прогон новый источник не запоминает и не переписывает', async () => {
  fresh()
  channelDown()
  await warmUp()
  channelPage([{ n: 1 }, { n: 2 }])

  await runOnce(true)

  assert.equal(model.requests.length, 0)
  assert.equal(rows('seen').length, 1)
  // Боевой прогон после него всё ещё видит источник новым.
  await runOnce()
  assert.deepEqual(telegram.to(CHANNEL), [])
  assert.equal(rows('seen').length, 3)
})

test('после сброса памяти источники снова читаются впервые', async () => {
  fresh()
  await warmUp()
  await import('../src/reset.ts')
  channelDown()
  await warmUp()

  channelPage([{ n: 1 }, { n: 2 }])
  await runOnce()

  assert.deepEqual(telegram.to(CHANNEL), [])
})

test('обновление работающего бота: новые посты прежних источников выходят', async () => {
  fresh()
  await warmUp()
  // База прежней версии: посты помнит, какие источники читала — нет.
  new DatabaseSync(process.env['DB_PATH']!).exec('DROP TABLE IF EXISTS read_sources')
  await import(`../src/store.ts?${'upgrade'}`)
  // Всё прежнее успело уйти со страницы: по самим постам источник не узнать.
  channelPage([{ n: 3 }])
  feedPage([{ n: 2 }])

  await runOnce()

  assert.equal(telegram.to(CHANNEL).length, 2)
})
