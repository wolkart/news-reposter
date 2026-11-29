import { ADMIN, CHANNEL, channelPage, fresh, model, rows, runOnce, setSetting, telegram, warmUp } from './harness.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'

async function newPhotoPost(): Promise<void> {
  fresh()
  await warmUp()
  channelPage([{ n: 3, photo: true }])
}

const methods = (chat: string | number) => telegram.to(chat).map((call) => call.method)
const remembered = () => rows('seen').some((row) => row['id'] === 'tg:chan/3')

for (const description of [
  'Bad Request: PHOTO_INVALID_DIMENSIONS',
  'Bad Request: IMAGE_PROCESS_FAILED',
  'Bad Request: file is too big',
  'Bad Request: file must be non-empty',
]) {
  test(`отказ по файлу (${description}) — пост выходит текстом`, async () => {
    await newPhotoPost()
    telegram.fail.set('sendPhoto', { code: 400, description })

    await runOnce()

    assert.deepEqual(methods(CHANNEL), ['sendPhoto', 'sendMessage'])
    assert.ok(remembered())
  })
}

for (const [name, failure] of [
  ['обрыв сети', 'drop'],
  ['лимит запросов', { code: 429, description: 'Too Many Requests: retry after 5' }],
  ['нет прав на фото', { code: 400, description: 'Bad Request: not enough rights to send photos to the chat' }],
  ['медиа запрещены в канале', { code: 400, description: 'Bad Request: CHAT_SEND_MEDIA_FORBIDDEN' }],
] as const) {
  test(`${name} — картинку не выкидываем, пост повторится`, async () => {
    await newPhotoPost()
    telegram.fail.set('sendPhoto', failure)

    await runOnce()

    assert.deepEqual(methods(CHANNEL), ['sendPhoto'])
    assert.ok(!remembered())
  })
}

test('превью: обрыв сети — в очереди пусто, пост повторится', async () => {
  await newPhotoPost()
  setSetting('autopost', false)
  telegram.fail.set('sendPhoto', 'drop')

  await runOnce()

  // Только сообщение о сбое, самого превью текстом нет.
  assert.deepEqual(
    telegram.to(ADMIN).filter((call) => call.method === 'sendMessage').map((call) => call.params['text']),
    ['⚠️ Обработано 0 из 1. Подробности в логе.'],
  )
  assert.deepEqual(rows('queue'), [])
  assert.ok(!remembered())
})

test('превью: отказ по файлу — показывается текстом', async () => {
  await newPhotoPost()
  setSetting('autopost', false)
  telegram.fail.set('sendPhoto', { code: 400, description: 'Bad Request: PHOTO_INVALID_DIMENSIONS' })

  await runOnce()

  assert.deepEqual(methods(ADMIN), ['sendPhoto', 'sendMessage'])
  assert.equal(rows('queue').length, 1)
  assert.ok(remembered())
})

test('превью ролика без звука не повторяется каждый прогон', async () => {
  fresh()
  await warmUp()
  setSetting('autopost', false)
  telegram.silentVideo = true
  channelPage([{ n: 3, video: true }])

  await runOnce()
  await runOnce()

  assert.equal(methods(ADMIN).filter((method) => method === 'sendVideo').length, 1)
  assert.equal(rows('queue').length, 1)
  assert.ok(remembered())
})

test('обрезка превью не разрезает экранированный символ пополам', async () => {
  // Пять сдвигов: в каком-то из них граница обрезки попадает внутрь «&amp;».
  for (let shift = 0; shift < 5; shift++) {
    await newPhotoPost()
    setSetting('autopost', false)
    model.reply = () => 'a'.repeat(shift) + '&'.repeat(600)

    await runOnce()

    const caption: string = telegram.to(ADMIN)[0]!.params['caption']
    assert.ok(caption.endsWith('…'), String(shift))
    assert.ok(!caption.replaceAll('&amp;', '').includes('&'), `сдвиг ${shift}: ${caption.slice(-8)}`)
  }
})
