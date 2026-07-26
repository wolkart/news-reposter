function stamp(): string {
  return new Date().toTimeString().slice(0, 8)
}

export const log = {
  step(n: number, total: number, message: string): void {
    console.log(`${stamp()} [${n}/${total}] ${message}`)
  },
  info(message: string): void {
    console.log(`${stamp()} ${message}`)
  },
  warn(message: string): void {
    console.warn(`${stamp()} ! ${message}`)
  },
  error(message: string, error?: unknown): void {
    const detail = error instanceof Error ? error.message : error ? String(error) : ''
    console.error(`${stamp()} ✗ ${message}${detail ? `: ${detail}` : ''}`)
  },
}
