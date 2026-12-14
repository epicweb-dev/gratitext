import { credential } from 'kody:runtime'
import { db, storage } from '../app/utils/db.server.ts'

const fixturePhone = '+447700900927'
const webhookPath =
	/^\/@kentcdodds\/webhooks\/gratitext\/twilio-sms\/[A-Za-z0-9_-]+$/

export default async function twilioSmsSmoke(input: { confirm?: string } = {}) {
	if (input.confirm !== 'gratitext-signed-fixture-only') {
		throw new Error('Explicit fixture confirmation is required')
	}

	let stage = 'fixture-preflight'
	let results: { stop: number; invalid: number; start: number } | undefined
	let fixtureAvailable = false
	let attemptedDelivery = false
	let cleaned = false
	try {
		const optOut = () =>
			db
				.selectFrom('OptOut')
				.select('id')
				.where('phoneNumber', '=', fixturePhone)
				.executeTakeFirst()
		stage = 'one-shot-setup'
		const setup = await storage.sql(
			'DELETE FROM "TwilioSmokeSetup" WHERE "id" = ? RETURNING "endpoint"',
			['twilio-sms'],
		)
		const endpoint = setup.rows[0]?.endpoint
		if (typeof endpoint !== 'string') throw new Error('Missing one-shot setup')

		stage = 'endpoint-validation'
		const url = new URL(endpoint)
		if (
			url.origin !== 'https://kody.codes' ||
			url.username ||
			url.password ||
			url.search ||
			url.hash ||
			!webhookPath.test(url.pathname) ||
			endpoint !== url.href
		)
			throw new Error('Unexpected webhook destination')

		stage = 'fixture-preflight'
		const [user, recipient, before] = await Promise.all([
			db
				.selectFrom('User')
				.select('id')
				.where('phoneNumber', '=', fixturePhone)
				.executeTakeFirst(),
			db
				.selectFrom('Recipient')
				.select('id')
				.where('phoneNumber', '=', fixturePhone)
				.executeTakeFirst(),
			optOut(),
		])
		if (user || recipient || before)
			throw new Error('Reserved fixture already in use')
		fixtureAvailable = true

		stage = 'sign'
		const key = await credential('twilio')
		const stop = new URLSearchParams({
			From: fixturePhone,
			Body: 'STOP',
		}).toString()
		const start = new URLSearchParams({
			From: fixturePhone,
			Body: 'START',
		}).toString()
		async function sign(body: string) {
			return key.sign({
				type: 'hmac',
				algorithm: 'hmac-sha1',
				encoding: 'base64',
				host: url.hostname,
				payload: { type: 'url.form-sorted', url: url.href, body },
			})
		}
		const [stopSignature, startSignature] = await Promise.all([
			sign(stop),
			sign(start),
		])
		async function post(body: string, signature: string) {
			attemptedDelivery = true
			const response = await fetch(url, {
				method: 'POST',
				redirect: 'error',
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					'X-Twilio-Signature': signature,
				},
				body,
			})
			await response.body?.cancel()
			return response.status
		}

		stage = 'signed-stop'
		const stopped = await post(stop, stopSignature)
		const optedOut = await optOut()
		if (stopped !== 200 || !optedOut) throw new Error('STOP was not applied')
		stage = 'invalid-signature'
		const invalid = await post(start, stopSignature)
		if (invalid !== 401 || (await optOut())?.id !== optedOut.id) {
			throw new Error('Invalid signature did not reject cleanly')
		}
		stage = 'signed-start'
		const started = await post(start, startSignature)
		if (started !== 200 || (await optOut()))
			throw new Error('START was not applied')
		results = { stop: stopped, invalid, start: started }
	} catch {
		// Do not expose gateway errors: they may include the secret endpoint URL.
	} finally {
		if (fixtureAvailable && attemptedDelivery) {
			try {
				await db
					.deleteFrom('OptOut')
					.where('phoneNumber', '=', fixturePhone)
					.execute()
				cleaned = !(await db
					.selectFrom('OptOut')
					.select('id')
					.where('phoneNumber', '=', fixturePhone)
					.executeTakeFirst())
			} catch {
				stage = 'fixture-cleanup'
			}
		}
	}
	return {
		pass: Boolean(results && cleaned),
		stage: results && cleaned ? 'complete' : stage,
		results,
		cleaned,
	}
}
