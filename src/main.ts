import { log } from './log.ts'
import { settings } from './settings.ts'
import { isRunning, runOnce } from './run.ts'
import { startPanel } from './panel.ts'

const dryRun = process.argv.includes('--dry')
const loop = process.argv.includes('--loop')

if (!loop) {
  await runOnce(dryRun)
  process.exit(0)
}

// Панель и планировщик живут в одном процессе: бот всё равно должен быть
// всегда на связи, поэтому отдельный планировщик не нужен.
startPanel()

async function tick(): Promise<void> {
  if (isRunning() || settings.paused) return
  await runOnce()
}

log.info(`планировщик: каждые ${settings.intervalMinutes} мин`)
await tick()

// Интервал перечитывается каждую минуту, чтобы смена в панели
// подхватывалась без перезапуска контейнера.
let elapsed = 0
setInterval(() => {
  elapsed += 1
  if (elapsed >= settings.intervalMinutes) {
    elapsed = 0
    void tick()
  }
}, 60_000)
