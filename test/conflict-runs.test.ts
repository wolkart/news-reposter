import { ADMIN, CHANNEL, channelPage, fresh, owner, rows, runOnce, startBot, telegram, until, warmUp } from './harness.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const conflict = { code: 409, description: 'Conflict: terminated by other getUpdates request', times: 1 }
const warnings = () => telegram.to(ADMIN).filter((call) => /уже запущен/.test(call.params['text']))

test('пока бот запущен в двух местах, прогоны пропускаются; прошло — идут снова', async () => {
  fresh()
  await warmUp()
  channelPage([{ n: 3 }])
  telegram.fail.set('getUpdates', conflict)

  await startBot(500)
  await until(() => warnings().length === 1, 'сообщение о втором запуске')
  assert.match(warnings()[0]!.params['text'], /Посты не публикую, пока работает другая копия/)

  // Нажатие доходит уже после удачного опроса. При двух живых копиях такие
  // опросы идут и между отказами, поэтому сами по себе они ничего не значат.
  await owner.press('run')
  await runOnce() // расписание

  assert.equal(telegram.last('answerCallbackQuery')!.params['text'], '⏸ Не публикую, пока работает другая копия')
  assert.deepEqual(telegram.to(CHANNEL), [])
  assert.equal(rows('runs').length, 1) // только разогревочный

  // Отказов больше нет — через несколько попыток прогоны идут сами.
  await new Promise((resolve) => setTimeout(resolve, 1600))
  await runOnce()
  assert.equal(telegram.to(CHANNEL).length, 1)

  // Новый конфликт — новая пауза, и владелец должен о ней узнать.
  telegram.fail.set('getUpdates', conflict)
  await until(() => warnings().length === 2, 'сообщение о повторном конфликте')

  // Ждём возврата опроса: остановить бота посреди паузы перед повтором нечем.
  const polls = telegram.polls
  await until(() => telegram.polls > polls + 1, 'возврат опроса')
})
