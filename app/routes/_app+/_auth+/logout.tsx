import {
	redirect,
	type ActionFunctionArgs,
	type ClientActionFunctionArgs,
} from 'react-router'
import { logout } from '#app/utils/auth.server.ts'
import { clearRecipientCache } from '#app/utils/recipient-cache.ts'

export async function loader() {
	return redirect('/')
}

export async function action({ request }: ActionFunctionArgs) {
	return logout({ request })
}

export async function clientAction({ serverAction }: ClientActionFunctionArgs) {
	clearRecipientCache()
	return serverAction()
}
