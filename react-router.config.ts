import { type Config } from '@react-router/dev/config'

export default {
	serverModuleFormat: 'esm',
	buildDirectory: process.env.KODY_BUILD ? 'build-kody' : 'build',
} satisfies Config
