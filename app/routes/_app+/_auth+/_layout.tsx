import { Outlet, useLoaderData } from 'react-router'
import { HoneypotProvider } from 'remix-utils/honeypot/react'
import { honeypot } from '#app/utils/honeypot.server.ts'

export function loader() {
	return honeypot.getInputProps()
}

export default function AuthLayout() {
	const honeyProps = useLoaderData<typeof loader>()
	return (
		<HoneypotProvider {...honeyProps}>
			<Outlet />
		</HoneypotProvider>
	)
}
