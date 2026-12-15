import { type LoaderFunctionArgs } from 'react-router'
import { loader as list } from '../_app+/recipients+/_layout.tsx'
import { loader as recipient } from '../_app+/recipients+/$recipientId.tsx'
import { loader as thread } from '../_app+/recipients+/$recipientId.index.tsx'
import { loadHistory } from '../_app+/recipients+/__history.server.ts'

export async function loader(args: LoaderFunctionArgs) {
	const { searchParams } = new URL(args.request.url)
	const routeArgs = {
		...args,
		params: { recipientId: searchParams.get('recipientId') ?? undefined },
	}
	const resource = searchParams.get('resource')
	const data =
		resource === 'list'
			? (await list(routeArgs)).data
			: resource === 'recipient'
				? (await recipient(routeArgs)).data
				: resource === 'thread'
					? (await thread(routeArgs)).data
					: resource === 'history'
						? await loadHistory(routeArgs)
						: null
	if (!data) throw new Response('Not found', { status: 404 })
	return Response.json(data, {
		headers: { 'Cache-Control': 'private, no-store' },
	})
}
