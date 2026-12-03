import { sendNextTexts } from '../../app/utils/send-next-texts.server.ts'
import { loadKodyConfig } from '../env.ts'

export default async function sendDueTexts() {
	await loadKodyConfig()
	return sendNextTexts()
}
