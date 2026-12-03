import { remember } from '@epic-web/remember'
import {
	clearIntervalAsync,
	setIntervalAsync,
} from 'set-interval-async/dynamic'
import { sendNextTexts } from './send-next-texts.server.ts'

export { sendNextTexts }

const cronIntervalRef = remember<{
	current: ReturnType<typeof setIntervalAsync> | null
}>('cronInterval', () => ({ current: null }))

export async function init() {
	console.log('initializing cron interval')
	if (cronIntervalRef.current) await clearIntervalAsync(cronIntervalRef.current)

	cronIntervalRef.current = setIntervalAsync(
		() => sendNextTexts().catch((err) => console.error(err)),
		1000 * 5,
	)
}
