/** Общая форма поста из любого источника. Всё, что ниже, работает только с ней. */
export type Post = {
  /** Уникальный id с префиксом источника: "tg:channel/1234", "rss:<guid>" */
  id: string
  /**
   * Какой источник из настроек его отдал: "tg:channel", "rss:<адрес ленты>".
   * Имя в source для этого не годится: владелец канала или сайта его меняет.
   */
  feed: string
  /** Человекочитаемое имя источника — для логов и подписи */
  source: string
  /** У RSS обычно есть, у Telegram нет */
  title?: string
  text: string
  url: string
  imageUrl?: string
  videoUrl?: string
  publishedAt: Date
}

/** Ступени лестницы картинок. Порядок задаётся в настройках. */
export type ImageMode = 'original' | 'stock' | 'generate'

export type Media = {
  kind: 'photo' | 'video'
  data: Buffer
  /** Какая ступень лестницы сработала — попадает в лог */
  origin: ImageMode
}
