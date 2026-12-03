/** URL of a file in `public/`, under the deploy's asset base. */
export function publicUrl(path: `/${string}`) {
	return `${import.meta.env.BASE_URL.replace(/\/$/, '')}${path}`
}
