import { readFileSync } from 'node:fs'

// Минимальный .env-ридер: одна зависимость меньше.
function loadDotEnv(): void {
  let raw: string
  try {
    raw = readFileSync('.env', 'utf8')
  } catch {
    return // .env нет — берём переменные из окружения (докер, CI)
  }
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq === -1) continue
    const key = trimmed.slice(0, eq).trim()

    let value = trimmed.slice(eq + 1).trim()

    // Комментарий в конце строки: KEY=значение  # пояснение.
    // Отрезаем, только если перед # есть пробел или значение целиком
    // начинается с # — иначе испортим ключ, где # является символом.
    if (!/^["']/.test(value)) {
      value = value.startsWith('#') ? '' : value.replace(/\s+#.*$/, '').trim()
    }

    value = value.replace(/^["']|["']$/g, '')
    if (!(key in process.env)) process.env[key] = value
  }
}

loadDotEnv()

const missing: string[] = []

function required(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    missing.push(name)
    return ''
  }
  return value
}

function optional(name: string): string | undefined {
  return process.env[name]?.trim() || undefined
}

export const env = {
  // Только эти двое обязательны: без них не поднимется панель,
  // а всё остальное настраивается уже в ней.
  botToken: required('TELEGRAM_BOT_TOKEN'),
  adminChatId: required('ADMIN_CHAT_ID'),

  // Заданы здесь — перебивают то, что выставлено в панели.
  targetChannel: optional('TARGET_CHANNEL'),

  /** Ключи провайдеров: какой заполнен, тот перебивает панель. */
  providerKeys: {
    openrouter: optional('OPENROUTER_API_KEY'),
    deepseek: optional('DEEPSEEK_API_KEY'),
    moonshot: optional('MOONSHOT_API_KEY'),
    groq: optional('GROQ_API_KEY'),
    local: optional('LOCAL_API_KEY'),
  } as Record<string, string | undefined>,

  /** Адрес локальной модели, если она не на порту по умолчанию */
  localBaseUrl: optional('LOCAL_BASE_URL'),

  /**
   * Адрес Bot API. Из настройки, а не из кода: тесты подставляют поддельный
   * Telegram на локальном порту и не могут задеть настоящий.
   */
  telegramApiRoot: optional('TELEGRAM_API_ROOT'),

  pexelsKey: optional('PEXELS_API_KEY'),
  geminiKey: optional('GEMINI_API_KEY'),
  dbPath: optional('DB_PATH') ?? 'data/reposter.db',
}

// Падаем на старте со списком всего, чего не хватает, а не по одному.
if (missing.length > 0) {
  console.error(
    `\nНе заполнены обязательные переменные в .env:\n` +
      missing.map((n) => `  - ${n}`).join('\n') +
      `\n\nСкопируй .env.example в .env и заполни.\n`,
  )
  process.exit(1)
}
