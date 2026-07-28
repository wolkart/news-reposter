import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

/**
 * Защита от SSRF.
 *
 * Мы ходим по адресам, которые пришли из ленты, то есть их задаёт не владелец
 * сервера, а автор источника. Скомпрометированный или враждебный фид может
 * подсунуть ссылку во внутреннюю сеть: на облачные метаданные (169.254.169.254,
 * там лежат ключи от всего аккаунта), на соседний контейнер, на localhost.
 *
 * Поэтому перед каждым запросом резолвим адрес и отказываемся идти в приватные
 * диапазоны. Перенаправления проверяем по одному: без этого достаточно отдать
 * 302 на внутренний адрес, и проверка первого хоста бесполезна.
 */

const MAX_REDIRECTS = 5

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true

  const [a = 0, b = 0] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true // link-local и метаданные облаков
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  if (a >= 224) return true // multicast и зарезервированное
  return false
}

function isPrivateIPv6(ip: string): boolean {
  const address = ip.toLowerCase()
  if (address === '::1' || address === '::') return true
  if (address.startsWith('fe80') || address.startsWith('fc') || address.startsWith('fd')) return true
  if (address.startsWith('::ffff:')) return isPrivateIPv4(address.slice(7))
  return false
}

async function assertPublic(target: string): Promise<void> {
  const url = new URL(target)

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`протокол ${url.protocol} запрещён`)
  }

  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await lookup(host, { all: true })

  for (const { address, family } of addresses) {
    const isPrivate = family === 6 ? isPrivateIPv6(address) : isPrivateIPv4(address)
    if (isPrivate) throw new Error(`${host} ведёт во внутреннюю сеть (${address})`)
  }
}

/**
 * fetch с обязательным таймаутом и проверкой каждого перенаправления.
 * Для внешних адресов пользуемся только им.
 */
export async function safeFetch(
  url: string,
  init: RequestInit = {},
  timeoutMs = 15_000,
): Promise<Response> {
  let current = url

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublic(current)

    const response = await fetch(current, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })

    if (response.status < 300 || response.status >= 400) return response

    const location = response.headers.get('location')
    if (!location) return response

    current = new URL(location, current).toString()
  }

  throw new Error('слишком много перенаправлений')
}
