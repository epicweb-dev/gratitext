export const prisma: any = new Proxy(
	{},
	{
		get() {
			throw new Error('The database is not ported to Kody storage yet')
		},
	},
)
