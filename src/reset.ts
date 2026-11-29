import { DatabaseSync } from 'node:sqlite'
import { env } from './env.ts'
// Создаёт таблицы: база прежней версии могла ещё не знать про read_sources.
import './store.ts'

/**
 * Сброс памяти о прочитанном — чтобы демонстрацию можно было повторить.
 *
 * Без этого второй дубль записи покажет «новых нет»: всё уже в базе.
 * Настройки не трогаем, только историю.
 */
const db = new DatabaseSync(env.dbPath)

const seen = db.prepare('DELETE FROM seen').run().changes
db.prepare('DELETE FROM read_sources').run()
const queue = db.prepare('DELETE FROM queue').run().changes
const runs = db.prepare('DELETE FROM runs').run().changes

console.log(`Забыто: ${seen} постов, ${queue} в очереди, ${runs} прогонов.`)
console.log('Настройки и ключи на месте. Следующий прогон снова будет первым.')
