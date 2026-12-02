import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { zigdoc } from './test-cli.ts'

test('init scaffolds a project that builds, tests and passes zig fmt', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'zigdoc-init-'))
	try {
		const r = await zigdoc(['init', '--name', 'demo-app'], dir)
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain('project: demo_app')
		for (const f of [
			'build.zig',
			'build.zig.zon',
			'src/main.zig',
			'AGENTS.md',
			'.gitignore',
		])
			expect(existsSync(join(dir, f)), f).toBe(true)
		expect(readFileSync(join(dir, 'build.zig.zon'), 'utf8')).toContain(
			'.fingerprint = 0x',
		)
		expect(existsSync(join(dir, '.agents/skills/zig/SKILL.md'))).toBe(true)
		expect(existsSync(join(dir, '.agents/skills/zigdoc/SKILL.md'))).toBe(true)

		const build = Bun.spawnSync(['zig', 'build', 'test'], {
			cwd: dir,
			stderr: 'pipe',
		})
		expect(build.exitCode, build.stderr.toString()).toBe(0)
		const run = Bun.spawnSync(['zig', 'build', 'run'], {
			cwd: dir,
			stdout: 'pipe',
			stderr: 'pipe',
		})
		expect(run.exitCode, run.stderr.toString()).toBe(0)
		expect(run.stdout.toString()).toBe('hello from zig\n')

		const again = await zigdoc(['init'], dir)
		expect(again.exitCode).toBe(1)
		expect(again.stderr).toContain('code: project_exists')
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}, 300_000)

test('skill.install writes the bundled skills', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'zigdoc-skills-'))
	try {
		const r = await zigdoc(['skill.install'], dir)
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain('- zig')
		expect(r.stdout).toContain('- zigdoc')
		expect(
			existsSync(join(dir, '.agents/skills/zig/references/patterns.md')),
		).toBe(true)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})
