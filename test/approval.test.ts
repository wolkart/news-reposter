import { ADMIN, CHANNEL, channelPage, fresh, model, owner, rows, runOnce, setSetting, startBot, telegram, warmUp } from './harness.ts'
import assert from 'node:assert/strict'
import { before, test } from 'node:test'

before(() => startBot())

/** Режим «спрашивать», один новый пост с фото: владельцу пришло превью. */
async function preview(): Promise<{ id: number; fileId: string }> {
  fresh()
  await warmUp()
  setSetting('autopost', false)
  channelPage([{ n: 3, photo: true }])
  await runOnce()
  const [item] = rows('queue')
  telegram.calls.length = 0
  return { id: item!['id'], fileId: item!['file_id'] }
}

const toast = () => telegram.last('answerCallbackQuery')!.params['text']

test('превью приходит владельцу с кнопками, в канал ничего; `<` экранирован', async () => {
  fresh()
  await warmUp()
  setSetting('autopost', false)
  model.reply = () => 'a < b'
  channelPage([{ n: 3, photo: true }])

  await runOnce()

  const call = telegram.to(ADMIN)[0]!
  assert.equal(call.method, 'sendPhoto')
  assert.match(call.params['caption'], /a &lt; b$/)
  const [id] = rows('queue').map((row) => row['id'])
  assert.deepEqual(
    call.params['reply_markup'].inline_keyboard[0].map((button: any) => button.callback_data),
    [`ok-${id}`, `no-${id}`],
  )
  assert.deepEqual(telegram.to(CHANNEL), [])
})

test('«Опубликовать»: фото уходит по номеру файла, повтор отклонён', async () => {
  const { id, fileId } = await preview()

  await owner.press(`ok-${id}`)

  const [call] = telegram.to(CHANNEL)
  assert.equal(call!.method, 'sendPhoto')
  assert.equal(call!.upload, false)
  assert.equal(call!.params['photo'], fileId)
  assert.deepEqual(rows('queue'), [])

  await owner.press(`ok-${id}`)
  assert.equal(toast(), 'Этот пост уже обработан')
  assert.equal(telegram.to(CHANNEL).length, 1)
})

test('публикация не вышла — пост остаётся в очереди и публикуется повторным нажатием', async () => {
  const { id } = await preview()
  telegram.fail.set('sendPhoto', { code: 403, description: 'Forbidden: not enough rights', chat: CHANNEL })

  await owner.press(`ok-${id}`)

  assert.equal(rows('queue').length, 1)
  assert.match(telegram.to(ADMIN).at(-1)!.params['text'], /^❌ Не смог опубликовать: .*not enough rights/)

  telegram.fail.clear()
  telegram.calls.length = 0
  await owner.press(`ok-${id}`)

  assert.equal(telegram.to(CHANNEL).length, 1)
  assert.deepEqual(rows('queue'), [])
})

test('вышло, но кнопку не перерисовать — из очереди всё равно уходит', async () => {
  const { id } = await preview()
  telegram.fail.set('editMessageReplyMarkup', { code: 400, description: 'Bad Request: message to edit not found' })

  await owner.press(`ok-${id}`)

  assert.deepEqual(rows('queue'), [])
  assert.ok(!telegram.to(ADMIN).some((call) => String(call.params['text']).startsWith('❌')))
})

test('«Пропустить» удаляет из очереди', async () => {
  const { id } = await preview()

  await owner.press(`no-${id}`)

  assert.deepEqual(rows('queue'), [])
  assert.deepEqual(telegram.to(CHANNEL), [])
})
