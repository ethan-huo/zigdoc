import { expect, test } from 'bun:test'

import { zigdoc } from './test-cli.ts'

// `@schema` is the agent-facing UI, so a broken schema is a broken product.
test('@schema lists the commands', async () => {
	const { stdout, stderr, exitCode } = await zigdoc(['@schema'])
	expect(exitCode, stderr).toBe(0)
	for (const cmd of [
		'### show',
		'### search',
		'### modules',
		'### init',
		'### skill.install',
	])
		expect(stdout).toContain(cmd)
})

test('@skill prints the embedded guide', async () => {
	const { stdout, stderr, exitCode } = await zigdoc(['@skill'])
	expect(exitCode, stderr).toBe(0)
	expect(stdout).toContain('## Looking up an API')
})

test('@skill unknown path names the files', async () => {
	const { stderr, exitCode } = await zigdoc(['@skill', 'nope.md'])
	expect(exitCode).toBe(1)
	expect(stderr).toContain('error: UNKNOWN_SKILL_FILE')
})
