import { env } from './env.ts'
import { readSettings, writeSetting } from './store.ts'
import { getProvider } from './providers.ts'
import type { ImageMode } from './types.ts'

/**
 * Значения по умолчанию. Применяются только при первом запуске:
 * дальше источник правды — таблица settings в sqlite, а правит её
 * панель в боте. Клиенту в этот файл заходить не нужно.
 */
const defaults = {
  sources: {
    /** Публичные Telegram-каналы, без @ и без ссылки */
    telegram: [] as string[],
    /** RSS/Atom-ленты */
    rss: [
      'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml',
      'https://techcrunch.com/category/artificial-intelligence/feed/',
    ] as string[],
  },

  /** Минут между прогонами */
  intervalMinutes: 30,

  /** Пауза: прогоны не запускаются, панель работает */
  paused: false,

  /**
   * true  — публикуем сразу.
   * false — присылаем готовый пост админу с кнопками «Опубликовать / Пропустить».
   */
  autopost: true,

  /**
   * Часы, через которые неотвеченный пост уходит из очереди сам.
   * Без этого очередь растёт бесконечно: за двое суток простоя набежало 35 штук.
   * 0 — не выбрасывать никогда.
   */
  queueMaxAgeHours: 24,

  /** Потолок очереди. Переполнилась — самые старые вылетают. 0 — без потолка. */
  queueMaxSize: 20,

  /** Куда публикуем. Пусто — берётся TARGET_CHANNEL из .env. */
  targetChannel: '',

  /** Какой провайдер моделей используем. id из providers.ts */
  provider: 'openrouter',

  /** Ключи по провайдерам. Пусто — берётся соответствующая строка из .env. */
  providerKeys: {} as Record<string, string>,

  /**
   * Если текст из ленты короче этого — идём на страницу и дочитываем статью.
   * Многие ленты отдают анонс на 150 символов. 0 — не дочитывать никогда.
   */
  enrichBelowChars: 600,

  /** Максимум публикаций за один прогон — предохранитель от лавины */
  maxPostsPerRun: 3,

  /**
   * Посты старше этого возраста не публикуем никогда.
   * Без этого бэклог большого фида будет публиковаться задом наперёд.
   */
  maxAgeHours: 72,

  /**
   * Минимум символов в заголовке+тексте. Короче — не публикуем.
   * Многие ленты отдают анонс в пару строк, и переписывать из него
   * означает дать модели выдумать факты.
   */
  minTextChars: 120,

  /** Любой slug из каталога OpenRouter */
  model: 'openai/gpt-4.1-mini',

  /** Модель для ступени generate */
  imageModel: 'gemini-2.5-flash-image',

  /** Порядок ступеней лестницы картинок. Первая сработавшая выигрывает. */
  imageChain: ['original', 'stock', 'generate'] as ImageMode[],

  /** Целевая длина поста. Держим под лимитом подписи Telegram (1024). */
  maxChars: 950,

  /** Промпт редактора — портирован из n8n-ноды News editor */
  rewritePrompt: `Ты профессиональный редактор новостей. Твоя задача — переписать присланный текст новости, сохранив все факты и смысл, но полностью изменив формулировки и стиль подачи.

Пиши на русском языке, даже если оригинал на другом.

ПРАВИЛА РЕДАКТИРОВАНИЯ:

1. ФАКТЫ И СМЫСЛ:
   - Сохрани все ключевые факты, цифры, даты и имена
   - Не добавляй информацию, которой нет в оригинале
   - Не упускай важные детали

2. СТИЛЬ И ФОРМУЛИРОВКИ:
   - Полностью перепиши все предложения своими словами
   - Используй синонимы и альтернативные конструкции
   - Измени порядок изложения информации, если это улучшит читаемость
   - Избегай прямого копирования фраз из оригинала

3. СТРУКТУРА:
   - Начинай с самого важного (перевёрнутая пирамида)
   - Используй короткие абзацы для лучшей читаемости

4. ТОН:
   - Информативный и нейтральный
   - Без эмоциональных оценок и кликбейта
   - Профессиональный, но доступный язык

5. ФОРМАТ ОТВЕТА:
   - Верни ТОЛЬКО переписанный текст
   - Без комментариев типа "Вот переписанный текст:" или "Готово"`,
}

export type Settings = typeof defaults

/**
 * Живой объект настроек. Все модули читают его в момент вызова,
 * поэтому изменение из панели подхватывается без перезапуска.
 */
export const settings: Settings = structuredClone(defaults)

Object.assign(settings, readSettings())

/** Сохраняет одно поле и сразу применяет его к текущему процессу. */
export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]): void {
  settings[key] = value
  writeSetting(key, value)
}

/**
 * Значения, которые можно задать двумя путями: строкой в .env (для тех, кто
 * ставит руками) или кнопкой в панели (для всех остальных). .env перебивает.
 */
export const resolved = {
  get targetChannel(): string {
    return env.targetChannel ?? settings.targetChannel
  },
  get apiKey(): string {
    return env.providerKeys[settings.provider] ?? settings.providerKeys[settings.provider] ?? ''
  },
  get baseUrl(): string {
    const provider = getProvider(settings.provider)
    return provider.id === 'local' ? (env.localBaseUrl ?? provider.baseUrl) : provider.baseUrl
  },
  /** Задано в .env — панель не должна предлагать это менять. */
  get channelLocked(): boolean {
    return Boolean(env.targetChannel)
  },
  get keyLocked(): boolean {
    return Boolean(env.providerKeys[settings.provider])
  },
}
