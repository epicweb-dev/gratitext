/**
 * This file contains utilities for using client hints for user preference which
 * are needed by the server, but are only known by the browser.
 */
import { getHintUtils } from '@epic-web/client-hints'
import {
	clientHint as colorSchemeHint,
	subscribeToSchemeChange,
} from '@epic-web/client-hints/color-scheme'
import * as React from 'react'
import { useRevalidator } from 'react-router'
import { useRequestInfo } from './request-info.ts'

function createHintsUtils(cookiePrefix = '') {
	return getHintUtils({
		theme: {
			...colorSchemeHint,
			cookieName: `${cookiePrefix}${colorSchemeHint.cookieName}`,
		},
		timeZone: {
		cookieName: `${cookiePrefix}CH-time-zone`,
		getValueCode: 'Intl.DateTimeFormat().resolvedOptions().timeZone',
		fallback: null,
		transform(value: string) {
			return value || null
		},
		},
	})
}

export function getHints(request: Request) {
	return createHintsUtils(process.env.KODY_COOKIE_PREFIX ?? '').getHints(request)
}

/**
 * @returns an object with the client hints and their values
 */
export function useHints() {
	const requestInfo = useRequestInfo()
	return requestInfo.hints
}

/**
 * @returns inline script element that checks for client hints and sets cookies
 * if they are not set then reloads the page if any cookie was set to an
 * inaccurate value.
 */
export function ClientHintCheck({
	nonce,
	cookiePrefix = '',
}: {
	nonce: string
	cookiePrefix?: string
}) {
	const { revalidate } = useRevalidator()
	React.useEffect(
		() => subscribeToSchemeChange(() => revalidate()),
		[revalidate],
	)

	return (
		<script
			nonce={nonce}
			dangerouslySetInnerHTML={{
				__html: createHintsUtils(cookiePrefix).getClientHintCheckScript(),
			}}
		/>
	)
}
