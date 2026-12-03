export function isSmsLive() {
	return process.env.KODY_BUILD !== 'true' || process.env.SMS_LIVE === 'true'
}

export function logSmsDryRun({
	recipientId,
	messageId,
}: {
	recipientId?: string | null
	messageId?: string | null
}) {
	console.info('Kody SMS dry-run', {
		recipientId: recipientId ?? null,
		messageId: messageId ?? null,
	})
}

export const smsDisabledResult = {
	status: 'error',
	error: 'SMS sending is disabled in Kody until SMS_LIVE is true.',
} as const
