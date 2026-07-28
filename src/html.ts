/**
 * Экранирование перед вставкой в сообщение с parse_mode: HTML.
 *
 * Текст поста приходит из чужого канала и проходит через модель — то есть
 * управляем им не мы. Один символ `<` заставит Telegram отклонить сообщение
 * целиком, и пост потеряется; а специально составленный источник смог бы
 * протащить в наш канал свою разметку и ссылки.
 */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Снятие тегов и HTML-сущностей. Портировано из n8n-ноды «Парсинг». */
export function stripHtml(html: string | undefined | null): string {
  if (!html) return ''
  let text = html.replace(/<br\s*\/?>/gi, '\n')
  text = text.replace(/<\/(p|div|li)>/gi, '\n')
  text = text.replace(/<[^>]+>/g, '')
  text = text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#33;/g, '!')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&hellip;/g, '…')
    .replace(/&amp;/g, '&') // последним, иначе распакует уже раскрытые сущности
  return text.replace(/\n{3,}/g, '\n\n').trim()
}
