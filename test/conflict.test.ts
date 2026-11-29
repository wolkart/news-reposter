import { ADMIN, fresh, owner, startBot, telegram, until } from './harness.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'

test('бот запущен в двух местах: одно сообщение, повторы и работа после', async () => {
  fresh()
  telegram.fail.set('getUpdates', {
    code: 409,
    description: 'Conflict: terminated by other getUpdates request',
    times: 3,
  })

  await startBot(30)
  await until(() => !telegram.fail.has('getUpdates') && telegram.polls > 3, 'повторы опроса')

  assert.deepEqual(
    telegram.to(ADMIN).map((call) => call.params['text']),
    [
      '⚠️ Этот бот уже запущен в другом месте. Остановите второй запуск — пока он работает, этот не получает нажатия. Посты не публикую, пока работает другая копия.',
    ],
  )

  // Второй запуск остановили — бот снова получает нажатия без перезапуска.
  telegram.calls.length = 0
  await owner.text('/start')
  assert.match(telegram.last('sendMessage')!.params['text'], /📡 <b>Репостер<\/b>/)
})
