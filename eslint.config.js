import { default as defaultConfig } from '@epic-web/config/eslint'

/** @type {import("eslint").Linter.Config} */
export default [
	{
		ignores: ['build-kody/**', 'dist-kody/**'],
	},
	...defaultConfig,
	// add custom config objects here:
	{
		files: ['**/tests/e2e/**'],
		rules: {
			// It treats any `.count()` as a Locator and can rewrite database assertions.
			'playwright/prefer-to-have-count': 'off',
		},
	},
]
