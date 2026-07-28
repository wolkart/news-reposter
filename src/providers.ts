/**
 * Провайдеры моделей.
 *
 * Все перечисленные говорят на одном языке — формате OpenAI chat/completions.
 * Поэтому добавить нового = добавить строку в эту таблицу, кода не нужно.
 *
 * Anthropic здесь намеренно нет: у него другая форма запроса (/v1/messages,
 * system отдельным полем, ответ в content[0].text). Правильно подключать его
 * через официальный SDK отдельной веткой, а не подделывать под этот формат.
 * Пока в этом нет нужды: OpenRouter проксирует в том числе и Anthropic.
 */
export type Provider = {
  id: string
  label: string
  baseUrl: string
  /** Переменная в .env, которая перебивает ключ из панели */
  envKey: string
  /** Куда человек идёт за ключом */
  keysUrl: string
  /** Модели, предлагаемые кнопками. Первая — по умолчанию. */
  models: string[]
  hint?: string
}

export const PROVIDERS: Provider[] = [
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    envKey: 'OPENROUTER_API_KEY',
    keysUrl: 'https://openrouter.ai/keys',
    hint: 'Один ключ на все модели: OpenAI, Anthropic, Google, DeepSeek и другие.',
    models: [
      'openai/gpt-4.1-mini',
      'openai/gpt-4.1',
      'anthropic/claude-sonnet-5',
      'google/gemini-2.5-flash',
      'deepseek/deepseek-chat',
      'openai/gpt-oss-20b:free',
    ],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    envKey: 'DEEPSEEK_API_KEY',
    keysUrl: 'https://platform.deepseek.com/api_keys',
    hint: 'Дёшево, хорошо справляется с переписыванием текста.',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'moonshot',
    label: 'Kimi (Moonshot)',
    baseUrl: 'https://api.moonshot.ai/v1',
    envKey: 'MOONSHOT_API_KEY',
    keysUrl: 'https://platform.moonshot.ai/console/api-keys',
    models: ['kimi-k2-0905-preview', 'moonshot-v1-32k'],
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    envKey: 'GROQ_API_KEY',
    keysUrl: 'https://console.groq.com/keys',
    hint: 'Очень быстрый, есть бесплатный лимит.',
    models: ['llama-3.3-70b-versatile', 'openai/gpt-oss-20b'],
  },
  {
    id: 'local',
    label: 'Локальная модель',
    baseUrl: 'http://localhost:11434/v1',
    envKey: 'LOCAL_API_KEY',
    keysUrl: 'https://ollama.com',
    hint: 'Ollama или LM Studio на этом же сервере. Бесплатно, ключ не нужен — впиши любую строку. Адрес меняется в LOCAL_BASE_URL.',
    models: ['qwen3:8b', 'llama3.1:8b'],
  },
]

export function getProvider(id: string): Provider {
  return PROVIDERS.find((provider) => provider.id === id) ?? PROVIDERS[0]!
}
