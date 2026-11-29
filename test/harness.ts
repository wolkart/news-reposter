/**
 * Всё для тестов через вход: поддельные Telegram и модель на локальном порту,
 * настоящая база во временном файле, образцы вместо сети.
 *
 * Подключается первым импортом. Модули бота грузятся только после того, как
 * окружение подменено: они читают .env и открывают базу в момент импорта.
 */
import dns from 'node:dns/promises'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, mock } from 'node:test'

export const ADMIN = 111
export const CHANNEL = '@test_channel'
export const KEY = 'sk-or-v1-goodkey0000000000abcd'

// --- Поддельный Telegram ---

export type Call = { method: string; params: Record<string, any>; upload: boolean }

type Failure = { code: number; description: string; chat?: string | number; times?: number }

export const telegram = {
  /** Все вызовы, кроме служебного опроса getUpdates */
  calls: [] as Call[],
  /** метод → ответ-ошибка; 'drop' — оборвать соединение, как при пропавшей сети */
  fail: new Map<string, Failure | 'drop'>(),
  /** Что отдать следующим опросом */
  updates: [] as { update_id: number }[],
  /** offset последнего опроса: всё, что меньше, бот уже обработал */
  offset: 0,
  polls: 0,
  /** Ролик без звука Telegram возвращает анимацией, без поля video */
  silentVideo: false,
  to(chat: string | number): Call[] {
    return this.calls.filter((call) => String(call.params['chat_id']) === String(chat))
  },
  last(method: string): Call | undefined {
    return this.calls.filter((call) => call.method === method).at(-1)
  },
}

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>) {
  const server = createServer((req, res) => void handler(req, res))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  return { server, url: `http://127.0.0.1:${port}` }
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

let messageId = 100

const tg = await listen(async (req, res) => {
  const method = req.url!.split('/').pop()!.split('?')[0]!
  const raw = await readBody(req)
  const type = req.headers['content-type'] ?? ''
  const upload = type.startsWith('multipart')
  let params: Record<string, any> = {}
  if (upload) {
    const form = await new Response(new Uint8Array(raw), { headers: { 'content-type': type } }).formData()
    for (const [name, value] of form) if (typeof value === 'string') params[name] = value
  } else if (raw.length) params = JSON.parse(raw.toString())
  if (typeof params['reply_markup'] === 'string') params['reply_markup'] = JSON.parse(params['reply_markup'])

  if (method === 'getUpdates') {
    telegram.polls += 1
    telegram.offset = params['offset'] ?? 0
  } else {
    telegram.calls.push({ method, params, upload })
  }

  res.setHeader('content-type', 'application/json')

  const failure = telegram.fail.get(method)
  if (failure === 'drop') return void req.socket.destroy()
  if (failure && (failure.chat === undefined || String(failure.chat) === String(params['chat_id']))) {
    if (failure.times !== undefined && --failure.times <= 0) telegram.fail.delete(method)
    res.statusCode = failure.code
    return void res.end(
      JSON.stringify({ ok: false, error_code: failure.code, description: failure.description }),
    )
  }

  if (method === 'getUpdates') {
    if (telegram.updates.length === 0) await sleep(20)
    return void res.end(JSON.stringify({ ok: true, result: telegram.updates.splice(0) }))
  }

  const message = { message_id: ++messageId, date: 0, chat: { id: ADMIN, type: 'private' } }
  const result =
    method === 'getMe'
      ? { id: 1, is_bot: true, first_name: 'bot', username: 'test_bot' }
      : method === 'sendPhoto'
        ? { ...message, photo: [{ file_id: `file-${messageId}`, file_unique_id: 'u', width: 1, height: 1 }] }
        : method === 'sendVideo'
          ? telegram.silentVideo
            ? { ...message, animation: { file_id: 'anim-1' } }
            : { ...message, video: { file_id: `file-${messageId}` } }
          : method === 'sendMessage' || method === 'editMessageText'
            ? message
            : true
  res.end(JSON.stringify({ ok: true, result }))
})

// --- Поддельная модель ---

export const model = {
  requests: [] as { system: string; user: string }[],
  /** Проверки ключа: куда стучались и с чем */
  checks: [] as { path: string; authorization: string }[],
  status: 200,
  delayMs: 0,
  reply: (user: string) => `Пересказ: ${user.split('\n')[1]}`,
}

const llm = await listen(async (req, res) => {
  const raw = (await readBody(req)).toString()
  res.setHeader('content-type', 'application/json')

  if (req.method === 'GET') {
    const authorization = req.headers.authorization ?? ''
    model.checks.push({ path: req.url!, authorization })
    // Список моделей у OpenRouter открыт без ключа — поддельный ведёт себя так же.
    if (req.url === '/models') return void res.end('{"data":[]}')
    res.statusCode = authorization === `Bearer ${KEY}` ? 200 : 401
    return void res.end(res.statusCode === 200 ? '{"data":{}}' : '{"error":{"message":"No auth"}}')
  }

  const [system, user] = JSON.parse(raw).messages.map((m: { content: string }) => m.content)
  model.requests.push({ system, user })
  if (model.delayMs) await sleep(model.delayMs)
  res.statusCode = model.status
  res.end(
    model.status === 200
      ? JSON.stringify({ choices: [{ message: { content: model.reply(user) } }] })
      : '{"error":{"message":"нет"}}',
  )
})

// --- Окружение ---

const dir = mkdtempSync(join(tmpdir(), 'reposter-test-'))
// .env читается из рабочего каталога. В каталоге продукта лежит настоящий,
// с токеном живого бота, поэтому уходим оттуда до импорта модулей.
process.chdir(dir)
for (const name of [
  'TARGET_CHANNEL',
  'OPENROUTER_API_KEY',
  'DEEPSEEK_API_KEY',
  'MOONSHOT_API_KEY',
  'GROQ_API_KEY',
  'LOCAL_API_KEY',
  'LOCAL_BASE_URL',
  'PEXELS_API_KEY',
  'GEMINI_API_KEY',
]) {
  delete process.env[name]
}
Object.assign(process.env, {
  TELEGRAM_BOT_TOKEN: '1:test',
  ADMIN_CHAT_ID: String(ADMIN),
  TELEGRAM_API_ROOT: tg.url,
  DB_PATH: join(dir, 'bot.db'),
})

// --- Образцы вместо сети ---

/** адрес → тело страницы; чего нет — 404 */
export const web = new Map<string, string>()

// Подменяются только DNS и сама загрузка. Фильтр приватных адресов в net.ts
// работает как в бою: он видит публичный адрес вместо настоящего.
const SAMPLE_HOSTS = new Set(['t.me', 'site.example', 'cdn.example', 'example.org', 'example.com'])
mock.method(dns, 'lookup', async (host: string) => {
  if (!SAMPLE_HOSTS.has(host)) throw new Error(`тест не ходит в сеть: ${host}`)
  return [{ address: '93.184.216.34', family: 4 }]
})
syncBuiltinESMExports()

const realFetch = globalThis.fetch
mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
  const url = String(input)
  if (url.startsWith('http://127.0.0.1:')) return realFetch(input, init)
  if (!SAMPLE_HOSTS.has(new URL(url).hostname)) throw new Error(`тест не ходит в сеть: ${url}`)
  const body = web.get(url)
  return new Response(body ?? '', {
    status: body === undefined ? 404 : 200,
    headers: { 'content-type': 'text/html' },
  })
})

/** Журнал бота: в вывод тестов не мешаем, но проверить можно. */
export const logs: string[] = []
for (const method of ['log', 'warn', 'error'] as const) {
  mock.method(console, method, (...args: unknown[]) => void logs.push(args.join(' ')))
}

// --- Модули бота ---

export const { PROVIDERS } = await import('../src/providers.ts')
PROVIDERS[0]!.baseUrl = llm.url
export const { settings, setSetting } = await import('../src/settings.ts')
export const store = await import('../src/store.ts')
export const { runOnce } = await import('../src/run.ts')

export const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

const db = new DatabaseSync(process.env['DB_PATH']!)

export const rows = (table: 'seen' | 'queue' | 'runs') =>
  db.prepare(`SELECT * FROM ${table}`).all() as Record<string, any>[]

export type Item = { n: number; text?: string; minutesAgo?: number; photo?: boolean; video?: boolean }

const long = (label: string) =>
  `${label}. ${'Подробности новости для проверки длины текста. '.repeat(14)}`
// Чем больше номер, тем свежее пост.
const when = (item: Item) => new Date(Date.now() - (item.minutesAgo ?? 100 - item.n) * 60_000)

/** Страница канала chan в разметке t.me/s/. */
export function channelPage(items: Item[]): void {
  const blocks = items.map(
    (item) => `<div class="tgme_widget_message_wrap js-widget_message_wrap"><div data-post="chan/${item.n}">
${item.photo ? `<a class="tgme_widget_message_photo_wrap" href="x" style="width:1px;background-image:url('https://cdn.example/${item.n}.jpg')"></a>` : ''}
${item.video ? `<video src="https://cdn.example/${item.n}.mp4"></video>` : ''}
<div class="tgme_widget_message_text js-message_text" dir="auto">${item.text ?? long(`Пост ${item.n}`)}</div>
<a class="tgme_widget_message_date" href="https://t.me/chan/${item.n}"><time datetime="${when(item).toISOString()}" class="time">1</time></a></div></div>`,
  )
  web.set('https://t.me/s/chan', `<section>${blocks.join('')}</section>`)
  for (const item of items) {
    if (item.photo) web.set(`https://cdn.example/${item.n}.jpg`, 'jpeg')
    if (item.video) web.set(`https://cdn.example/${item.n}.mp4`, 'mp4')
  }
}

/** Лента site.example/feed. */
export function feedPage(items: Item[]): void {
  const entries = items.map(
    (item) => `<item><title>Лента ${item.n}</title><link>https://site.example/${item.n}</link>
<description>${long(`Статья ${item.n}`)}</description><pubDate>${when(item).toUTCString()}</pubDate></item>`,
  )
  web.set('https://site.example/feed', `<rss><channel><title>Сайт</title>${entries.join('')}</channel></rss>`)
}

/** Чистое состояние: пустая память, один канал и одна лента, всё заполнено. */
export function fresh(): void {
  for (const table of ['seen', 'read_sources', 'queue', 'runs', 'settings']) db.exec(`DELETE FROM ${table}`)
  setSetting('sources', { telegram: ['chan'], rss: ['https://site.example/feed'] })
  setSetting('targetChannel', CHANNEL)
  setSetting('providerKeys', { openrouter: KEY })
  setSetting('provider', 'openrouter')
  setSetting('model', 'openai/gpt-4.1-mini')
  setSetting('autopost', true)
  setSetting('paused', false)
  setSetting('maxPostsPerRun', 3)
  setSetting('queueMaxAgeHours', 24)
  setSetting('queueMaxSize', 20)
  telegram.calls.length = 0
  telegram.fail.clear()
  telegram.silentVideo = false
  model.requests.length = 0
  model.checks.length = 0
  model.status = 200
  model.delayMs = 0
  model.reply = (user) => `Пересказ: ${user.split('\n')[1]}`
  logs.length = 0
  web.clear()
  channelPage([{ n: 1 }, { n: 2 }])
  feedPage([{ n: 1 }])
}

/** Первый прогон уже был: источники запомнены, дальше публикуется только новое. */
export async function warmUp(): Promise<void> {
  await runOnce()
  telegram.calls.length = 0
}

export async function until(check: () => boolean, what = 'условие'): Promise<void> {
  for (let i = 0; i < 300 && !check(); i++) await sleep(10)
  if (!check()) throw new Error(`не дождался: ${what}`)
}

// --- Владелец у телефона ---

let updateId = 0
const user = (id: number) => ({ id, is_bot: false, first_name: 'u' })
const chat = (id: number) => ({ id, type: 'private', first_name: 'u' })

/** Отдаёт апдейт опросу и ждёт, пока бот его обработает. */
async function deliver(update: Record<string, unknown>): Promise<void> {
  const update_id = ++updateId
  telegram.updates.push({ update_id, ...update })
  // Следующий опрос с большим offset бот шлёт только после обработки.
  await until(() => telegram.offset > update_id, 'обработку апдейта')
}

export const owner = {
  text(text: string, from = ADMIN, message_id = 500) {
    const entities = text.startsWith('/') ? [{ type: 'bot_command', offset: 0, length: text.length }] : []
    return deliver({ message: { message_id, date: 0, chat: chat(from), from: user(from), text, entities } })
  },
  press(data: string, from = ADMIN) {
    return deliver({
      callback_query: {
        id: String(updateId + 1),
        chat_instance: '1',
        data,
        from: user(from),
        message: { message_id: 7, date: 1, chat: chat(from) },
      },
    })
  },
}

/** Запускает панель так же, как `npm run loop`: настоящим опросом. */
export async function startBot(conflictRetryMs?: number): Promise<void> {
  const { startPanel } = await import('../src/panel.ts')
  const { bot } = await import('../src/telegram-api.ts')
  startPanel(conflictRetryMs)
  await until(() => telegram.polls > 0, 'запуск опроса')
  stopBot = () => bot.stop()
}

let stopBot: (() => Promise<void>) | undefined

// Один общий after: бота останавливаем, пока поддельные серверы ещё живы.
after(async () => {
  await stopBot?.()
  for (const { server } of [tg, llm]) {
    server.closeAllConnections()
    server.close()
  }
  db.close()
  rmSync(dir, { recursive: true, force: true })
})
