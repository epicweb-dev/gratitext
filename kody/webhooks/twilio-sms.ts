import { handleSmsWebhook } from '../../app/utils/sms-webhook.server.ts'
import { loadKodyConfig } from '../env.ts'

export default async function handleTwilioSms(request: Request) {
	await loadKodyConfig()
	return handleSmsWebhook(request)
}
