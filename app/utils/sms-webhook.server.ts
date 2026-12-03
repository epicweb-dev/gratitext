import { createId } from '@paralleldrive/cuid2'
import { batch, db } from '#app/utils/db.server.js'

export async function handleSmsWebhook(request: Request) {
	const body = new URLSearchParams(await request.text())
	const from = body.get('From')
	const message = body.get('Body')
	if (!from?.trim() || message === null) {
		throw new Response('From and Body are required', { status: 400 })
	}

	switch (message.trim()) {
		case 'STOP': {
			const now = new Date()
			await batch([
				db.deleteFrom('OptOut').where('phoneNumber', '=', from),
				db.insertInto('OptOut').values({
					id: createId(),
					phoneNumber: from,
					createdAt: now,
					updatedAt: now,
				}),
			])
			break
		}
		case 'START':
			await db.deleteFrom('OptOut').where('phoneNumber', '=', from).execute()
			break
	}

	return new Response('<?xml version="1.0" encoding="UTF-8"?><Response></Response>', {
		headers: { 'Content-Type': 'text/xml' },
	})
}
