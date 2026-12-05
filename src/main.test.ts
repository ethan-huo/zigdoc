import { verify } from '@celados/argc'
import { expect, test } from 'bun:test'

import { router } from './router.ts'
import { zigdoc } from './test-cli.ts'

test('router schema, positionals, and examples pass verify()', async () => {
	const result = await verify(router, { name: 'zigdoc' })
	expect(result.commands).toBe(5)
})

// `@schema` is the agent-facing UI, so a broken schema is a broken product.
test('@schema expands core commands and folds setup commands', async () => {
	const { stdout, stderr, exitCode } = await zigdoc(['@schema'])
	expect(exitCode, stderr).toBe(0)
	for (const cmd of ['### show', '### search', '### modules'])
		expect(stdout).toContain(cmd)
	expect(stdout).toContain('### + 1 — folded command')
	expect(stdout).toContain('init —')
	expect(stdout).toContain('### skill.* 1 —')
	expect(stdout).not.toContain('### init')
	expect(stdout).not.toContain('### skill.install')

	const initSchema = await zigdoc(['@schema', 'init'])
	expect(initSchema.exitCode, initSchema.stderr).toBe(0)
	expect(initSchema.stdout).toContain('### init')

	const skillSchema = await zigdoc(['@schema', 'skill.*'])
	expect(skillSchema.exitCode, skillSchema.stderr).toBe(0)
	expect(skillSchema.stdout).toContain('### skill.install')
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

test('show reports bad_query before checking for zig on PATH', async () => {
	const { stderr, exitCode } = await zigdoc(['show', 'std..x'], undefined, {
		PATH: '',
	})
	expect(exitCode).toBe(1)
	expect(stderr).toContain('code: bad_query')
	expect(stderr).toContain('query: std..x')
})
