import { ADMIN, CHANNEL, channelPage, fresh, KEY, logs, model, owner, PROVIDERS, rows, runOnce, setSetting, settings, startBot, telegram, until, warmUp } from './harness.ts'
import assert from 'node:assert/strict'
import { before, test } from 'node:test'

const { getProvider } = await import('../src/providers.ts')

before(() => startBot())

test('/start — главный экран', async () => {
  fresh()
  setSetting('providerKeys', {})
  await owner.text('/start')
  assert.match(
    telegram.last('sendMessage')!.params['text'],
    /^⚠️ <b>Не хватает: ключ модели<\/b>\nБез этого прогоны не пойдут\./,
  )
})

test('чужому боту не отвечает ничем', async () => {
  fresh()
  await owner.text('/start', 999)
  await owner.press('run', 999)
  assert.deepEqual(telegram.calls, [])
})

test('канал без @ дополняется', async () => {
  fresh()
  await owner.press('edit-channel')
  await owner.text('my_channel')
  assert.match(telegram.last('sendMessage')!.params['text'], /^📢 Канал: @my_channel/)
  assert.equal(telegram.last('sendMessage')!.params['chat_id'], ADMIN)
})

const sentToOwner = () => telegram.to(ADMIN).map((call) => String(call.params['text']))

async function enterKey(value: string, message = 600) {
  await owner.press('edit-key')
  await owner.text(value, ADMIN, message)
}

test('фальшивый ключ OpenRouter не сохраняется, сообщение с ним удаляется', async () => {
  fresh()
  setSetting('providerKeys', {})

  await enterKey('sk-or-v1-000000000000000000', 601)

  assert.equal(telegram.last('deleteMessage')!.params['message_id'], 601)
  assert.deepEqual(settings.providerKeys, {})
  assert.deepEqual(model.checks.map((check) => check.path), ['/key'])
  assert.match(sentToOwner().at(-1)!, /проверьте, что скопировали ключ целиком/)
  assert.ok(!sentToOwner().some((text) => text.includes('sk-or-v1-000000000000000000')))
})

test('рабочий ключ сохраняется, на экране только огрызок', async () => {
  fresh()
  setSetting('providerKeys', {})

  await enterKey(KEY, 602)

  assert.equal(telegram.last('deleteMessage')!.params['message_id'], 602)
  assert.equal(settings.providerKeys['openrouter'], KEY)
  assert.match(sentToOwner().at(-1)!, /^🔑 Ключ сохранён: <code>sk-or-v1-g…abcd<\/code>/)
  assert.ok(!sentToOwner().some((text) => text.includes(KEY)))
})

test('нет связи с провайдером — ключ не сохраняется', async () => {
  fresh()
  setSetting('providerKeys', {})
  const openrouter = PROVIDERS[0]!
  const address = openrouter.baseUrl
  openrouter.baseUrl = 'http://127.0.0.1:1'

  try {
    await enterKey(KEY)
  } finally {
    openrouter.baseUrl = address
  }

  assert.deepEqual(settings.providerKeys, {})
  assert.match(sentToOwner().at(-1)!, /Нет связи с OpenRouter/)
})

test('«Проверить»: пустой ключ — без запроса, рабочий принят, чужой отклонён', async () => {
  fresh()
  setSetting('providerKeys', {})
  await owner.press('check-key')
  assert.equal(sentToOwner().at(-1), '❌ ключ не задан')
  assert.deepEqual(model.checks, [])

  setSetting('providerKeys', { openrouter: KEY })
  await owner.press('check-key')
  assert.equal(sentToOwner().at(-1), '✅ Ключ принят, OpenRouter отвечает')

  setSetting('providerKeys', { openrouter: 'sk-or-v1-wrong' })
  await owner.press('check-key')
  assert.equal(sentToOwner().at(-1), '❌ 401: {"error":{"message":"No auth"}}')
})

test('у остальных провайдеров ключ проверяется списком моделей', async () => {
  fresh()
  const deepseek = getProvider('deepseek')
  deepseek.baseUrl = PROVIDERS[0]!.baseUrl
  setSetting('provider', 'deepseek')

  await enterKey('sk-deepseek-123456')

  assert.deepEqual(model.checks, [{ path: '/models', authorization: 'Bearer sk-deepseek-123456' }])
  assert.equal(settings.providerKeys['deepseek'], 'sk-deepseek-123456')
})

const toasts = () => telegram.calls.filter((call) => call.method === 'answerCallbackQuery').map((call) => call.params['text'])
const runFinished = () =>
  telegram.calls.some((call) => call.method === 'editMessageText' && /Опубликовано: \d/.test(call.params['text']))

test('два «Прогнать сейчас» подряд: второй отклонён, дублей в канале нет', async () => {
  fresh()
  await warmUp()
  channelPage([{ n: 3 }])
  model.delayMs = 100

  await owner.press('run')
  await owner.press('run')

  assert.deepEqual(toasts(), ['Запускаю…', '⏳ Прогон уже идёт — дождись итога'])
  await until(runFinished, 'итог прогона')
  assert.equal(telegram.to(CHANNEL).length, 1)
})

test('кнопка во время прогона по расписанию — тоже отказ, и наоборот без дублей', async () => {
  fresh()
  await warmUp()
  channelPage([{ n: 3 }])
  model.delayMs = 100

  const scheduled = runOnce()
  await owner.press('run')
  const second = await runOnce()
  await scheduled

  assert.deepEqual(toasts(), ['⏳ Прогон уже идёт — дождись итога'])
  assert.equal(second.published, 0)
  assert.equal(telegram.to(CHANNEL).length, 1)
  assert.equal(rows('runs').length, 2) // разогревочный и один настоящий
})

async function addSource(kind: 'tg' | 'rss', value: string) {
  await owner.press(`add-${kind}`)
  await owner.text(value)
}

const seenIds = () => rows('seen').map((row) => String(row['id']))

test('найденное при добавлении источника запоминается и в канал не уходит', async () => {
  fresh()
  setSetting('sources', { telegram: [], rss: ['https://site.example/feed'] })
  await warmUp()

  await addSource('tg', 'https://t.me/chan')
  await runOnce()

  assert.deepEqual(settings.sources.telegram, ['chan'])
  assert.ok(seenIds().includes('tg:chan/1') && seenIds().includes('tg:chan/2'))
  assert.deepEqual(telegram.to(CHANNEL), [])
})

test('у добавленной ленты архив тоже запоминается', async () => {
  fresh()
  setSetting('sources', { telegram: ['chan'], rss: [] })
  await warmUp()

  await addSource('rss', 'https://site.example/feed')
  await runOnce()

  assert.equal(rows('seen').length, 3)
  assert.deepEqual(telegram.to(CHANNEL), [])
})

test('повторное добавление источника не съедает его новые посты', async () => {
  fresh()
  await warmUp()
  channelPage([{ n: 3 }])

  await addSource('tg', 'chan')

  assert.ok(!seenIds().includes('tg:chan/3'))
})

test('источник, добавленный до первого прогона, не отменяет первый прогон', async () => {
  fresh()
  // Память пуста: если отметить только новый канал, архив ленты сочтётся новым.
  setSetting('sources', { telegram: [], rss: ['https://site.example/feed'] })

  await addSource('tg', 'chan')
  await runOnce()

  assert.deepEqual(telegram.to(CHANNEL), [])
  assert.equal(rows('seen').length, 3)
})

test('ошибку «текст не изменился» панель глотает молча', async () => {
  fresh()
  telegram.fail.set('editMessageText', {
    code: 400,
    description: 'Bad Request: message is not modified: specified new message content is the same',
  })

  await owner.press('main')

  assert.equal(telegram.calls.filter((call) => call.method === 'sendMessage').length, 0)
  assert.ok(!logs.some((line) => line.includes('✗')))
})

test('другая ошибка отрисовки уходит в журнал и владельцу', async () => {
  fresh()
  telegram.fail.set('editMessageText', { code: 400, description: "Bad Request: can't parse entities" })

  await owner.press('main')

  assert.match(telegram.last('sendMessage')!.params['text'], /^⚠️ Не смог обновить панель: .*can't parse entities/)
  assert.equal(String(telegram.last('sendMessage')!.params['chat_id']), String(ADMIN))
  assert.ok(logs.some((line) => line.includes("can't parse entities")))
})
