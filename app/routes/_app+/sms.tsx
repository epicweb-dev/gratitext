// https://www.twilio.com/docs/usage/webhooks/messaging-webhooks#incoming-message-webhook
import { invariantResponse } from '@epic-web/invariant'
import { type ActionFunctionArgs } from 'react-router'
import { createId } from '@paralleldrive/cuid2'
import { batch, db } from '#app/utils/db.server.js'

export async function action({ request }: ActionFunctionArgs) {
	await validateTwilio(request)

	const body = new URLSearchParams(await request.text())

	const content = (body.get('Body') ?? '').trim()

	switch (content) {
		case 'STOP': {
			const from = body.get('From')
			if (!from) break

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
		case 'START': {
			const from = body.get('From')
			if (!from) break

			await db.deleteFrom('OptOut').where('phoneNumber', '=', from).execute()
			break
		}
	}

	return new Response(
		`<?xml version="1.0" encoding="UTF-8"?><Response></Response>`,
		{ headers: { 'Content-Type': 'text/xml' } },
	)
}

async function validateTwilio(request: Request) {
	request = request.clone()

	const twilioHeader = request.headers.get('X-Twilio-Signature')
	invariantResponse(twilioHeader, 'Missing X-Twilio-Signature header')

	const bodyText = await request.text()
	console.log({
		twilioHeader,
		url: request.url,
		body: bodyText,
		headers: request.headers,
	})

	const url = new URL(request.url)
	const protocol = request.headers.get('x-forwarded-proto') || url.protocol
	const host = request.headers.get('host') || url.host
	const fullUrl = `${protocol}://${host}${url.pathname}`

	const params = new URLSearchParams(bodyText)
	const data = Array.from(params.entries())
		.sort(([a], [b]) => a.localeCompare(b))
		.reduce((acc, [key, value]) => acc + key + value, fullUrl)

	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(process.env.TWILIO_TOKEN),
		{ name: 'HMAC', hash: 'SHA-1' },
		false,
		['sign'],
	)
	const signature = await crypto.subtle.sign(
		'HMAC',
		key,
		new TextEncoder().encode(data),
	)
	const expectedSignature = btoa(
		String.fromCharCode(...new Uint8Array(signature)),
	)
	const isValidHeader = timingSafeEqual(twilioHeader, expectedSignature)

	invariantResponse(!isValidHeader, 'Invalid Twilio signature')
}

function timingSafeEqual(left: string, right: string) {
	let mismatch = left.length ^ right.length
	for (let index = 0; index < Math.max(left.length, right.length); index++) {
		mismatch |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0)
	}
	return mismatch === 0
}
