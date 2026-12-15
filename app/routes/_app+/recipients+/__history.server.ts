import { invariantResponse } from '@epic-web/invariant'
import { type LoaderFunctionArgs } from 'react-router'
import { requireUserId } from '#app/utils/auth.server.ts'
import { getHints } from '#app/utils/client-hints.tsx'
import { db } from '#app/utils/db.server.ts'
import { formatThreadDate, formatThreadTime } from '#app/utils/format-date.ts'

const PAST_MESSAGES_PER_PAGE = 30

function parseDateValue(value: string) {
	if (!value) return null
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
	if (!match) return null
	const year = Number(match[1])
	const month = Number(match[2])
	const day = Number(match[3])
	if (!year || !month || !day) return null
	return { year, month, day }
}

function getStartDate(value: string, timeZone: string) {
	const parts = parseDateValue(value)
	if (!parts) return null
	try {
		const start = getDateInTimeZone(
			parts.year,
			parts.month,
			parts.day,
			timeZone,
		)
		return Number.isNaN(start.getTime()) ? null : start
	} catch {
		return null
	}
}

function getEndDate(value: string, timeZone: string) {
	const parts = parseDateValue(value)
	if (!parts) return null
	try {
		const nextDay = new Date(
			Date.UTC(parts.year, parts.month - 1, parts.day + 1),
		)
		const end = getDateInTimeZone(
			nextDay.getUTCFullYear(),
			nextDay.getUTCMonth() + 1,
			nextDay.getUTCDate(),
			timeZone,
		)
		return Number.isNaN(end.getTime()) ? null : end
	} catch {
		return null
	}
}

function getDateInTimeZone(
	year: number,
	month: number,
	day: number,
	timeZone: string,
) {
	const utcDate = new Date(Date.UTC(year, month - 1, day))
	const offset = getTimeZoneOffset(utcDate, timeZone)
	return new Date(utcDate.getTime() - offset)
}

function getTimeZoneOffset(date: Date, timeZone: string) {
	const formatter = new Intl.DateTimeFormat('en-US', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23',
	})
	const parts = formatter.formatToParts(date)
	const values = Object.fromEntries(
		parts.map(({ type, value }) => [type, value]),
	)
	const asUTC = Date.UTC(
		Number(values.year),
		Number(values.month) - 1,
		Number(values.day),
		Number(values.hour),
		Number(values.minute),
		Number(values.second),
	)
	return asUTC - date.getTime()
}

export async function loadHistory({ params, request }: LoaderFunctionArgs) {
	const userId = await requireUserId(request)
	const recipient = await db
		.selectFrom('Recipient')
		.select(['id', 'timeZone'])
		.where('id', '=', params.recipientId ?? '')
		.where('userId', '=', userId)
		.executeTakeFirst()
	invariantResponse(recipient, 'Recipient not found', { status: 404 })
	return getHistory(
		recipient.id,
		getHints(request).timeZone || recipient.timeZone,
		new URL(request.url).searchParams,
	)
}

export async function getHistory(
	recipientId: string,
	timeZone: string,
	filters: URLSearchParams,
) {
	const searchQuery = filters.get('search') ?? ''
	const cursor = filters.get('cursor')
	const startDate = getStartDate(filters.get('startDate') ?? '', timeZone)
	const endDate = getEndDate(filters.get('endDate') ?? '', timeZone)
	let pastQuery = db
		.selectFrom('Message')
		.select(['id', 'content', 'sentAt'])
		.where('recipientId', '=', recipientId)
		.where('sentAt', 'is not', null)
	if (startDate) pastQuery = pastQuery.where('sentAt', '>=', startDate)
	if (endDate) pastQuery = pastQuery.where('sentAt', '<', endDate)
	if (searchQuery) {
		pastQuery = pastQuery.where('content', 'like', `%${searchQuery}%`)
	}
	if (cursor) {
		const cursorMessage = await db
			.selectFrom('Message')
			.select(['id', 'sentAt'])
			.where('id', '=', cursor)
			.where('recipientId', '=', recipientId)
			.executeTakeFirst()
		if (cursorMessage?.sentAt) {
			pastQuery = pastQuery.where((eb) =>
				eb.or([
					eb('sentAt', '<', cursorMessage.sentAt!),
					eb.and([
						eb('sentAt', '=', cursorMessage.sentAt!),
						eb('id', '<', cursorMessage.id),
					]),
				]),
			)
		}
	}
	const pastMessages = await pastQuery
		.orderBy('sentAt', 'desc')
		.orderBy('id', 'desc')
		.limit(PAST_MESSAGES_PER_PAGE + 1)
		.execute()
	const hasMorePast = pastMessages.length > PAST_MESSAGES_PER_PAGE
	const pastPageMessages = hasMorePast
		? pastMessages.slice(0, PAST_MESSAGES_PER_PAGE)
		: pastMessages
	const nextCursor = hasMorePast
		? pastPageMessages[pastPageMessages.length - 1]?.id
		: null

	return {
		nextCursor,
		pastMessages: pastPageMessages.map((m) => ({
			id: m.id,
			sentAtDisplay: formatThreadDate(m.sentAt!, timeZone),
			sentAtTime: formatThreadTime(m.sentAt!, timeZone),
			sentAtIso: m.sentAt!.toISOString(),
			content: m.content,
		})),
	}
}
