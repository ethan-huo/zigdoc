import { expect, test } from 'bun:test'
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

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

test('skill.install updates only the files it ships', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'zigdoc-skills-'))
	try {
		const own = join(dir, '.agents/skills/zig/notes.md')
		const shipped = join(dir, '.agents/skills/zig/SKILL.md')
		mkdirSync(dirname(own), { recursive: true })
		writeFileSync(own, 'my notes\n')
		writeFileSync(shipped, 'stale\n')

		const r = await zigdoc(['skill.install'], dir)
		expect(r.exitCode, r.stderr).toBe(0)
		const out = Bun.YAML.parse(r.stdout) as {
			written: string[]
			kept: string[]
		}
		expect(out.written).toContain('.agents/skills/zig/SKILL.md')
		expect(readFileSync(own, 'utf8')).toBe('my notes\n')
		expect(readFileSync(shipped, 'utf8')).not.toBe('stale\n')

		const again = await zigdoc(['skill.install'], dir)
		const second = Bun.YAML.parse(again.stdout) as {
			written: string[]
			unchanged: string[]
		}
		expect(second.written).toEqual([])
		expect(second.unchanged).toContain('.agents/skills/zig/SKILL.md')
		expect(readFileSync(own, 'utf8')).toBe('my notes\n')
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test('init keeps existing skill files and reports them as kept', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'zigdoc-init-keep-'))
	try {
		const mine = join(dir, '.agents/skills/zig/SKILL.md')
		const extra = join(dir, '.agents/skills/zigdoc/extra.md')
		mkdirSync(dirname(mine), { recursive: true })
		mkdirSync(dirname(extra), { recursive: true })
		writeFileSync(mine, 'my zig skill\n')
		writeFileSync(extra, 'extra\n')
		writeFileSync(join(dir, 'AGENTS.md'), 'mine\n')

		const r = await zigdoc(['init'], dir)
		expect(r.exitCode, r.stderr).toBe(0)
		const out = Bun.YAML.parse(r.stdout) as {
			kept: string[]
			created: string[]
		}
		expect(out.kept).toEqual(
			expect.arrayContaining(['AGENTS.md', '.agents/skills/zig/SKILL.md']),
		)
		expect(readFileSync(mine, 'utf8')).toBe('my zig skill\n')
		expect(readFileSync(extra, 'utf8')).toBe('extra\n')
		expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toBe('mine\n')
		expect(existsSync(join(dir, '.agents/skills/zigdoc/SKILL.md'))).toBe(true)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}, 120_000)
