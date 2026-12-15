import { handleSmsWebhook } from '../../app/utils/sms-webhook.server.ts'
import { loadKodyConfig } from '../env.ts'

type KodyWebhookEnvelope = {
	request?: {
		method?: string
		contentType?: string | null
		headers?: Record<string, string>
		body?: string
	}
}

export default async function handleTwilioSms(
	input: Request | KodyWebhookEnvelope,
) {
	await loadKodyConfig()
	const request =
		input instanceof Request
			? input
			: new Request('https://kody.codes/webhooks/twilio-sms', {
					method: input?.request?.method ?? 'POST',
					headers: {
						'Content-Type':
							input?.request?.contentType ??
							'application/x-www-form-urlencoded',
						...(input?.request?.headers ?? {}),
					},
					body: input?.request?.body ?? '',
				})
	await handleSmsWebhook(request)
	return { ok: true }
}
