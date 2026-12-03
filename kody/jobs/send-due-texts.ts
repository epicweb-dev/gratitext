import { sendNextTexts } from '../../app/utils/cron-runner.server.ts'
import { loadKodyConfig } from '../env.ts'

export default async function sendDueTexts() {
	await loadKodyConfig()
	return sendNextTexts()
}
