import { domainError } from '@celados/argc'
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import { embedProjectSkills } from './skills.embed.ts' with { type: 'macro' }
import agentsMd from './templates/AGENTS.md' with { type: 'text' }
import buildZig from './templates/build.zig.tpl' with { type: 'text' }
import gitignore from './templates/gitignore.tpl' with { type: 'text' }
import mainZig from './templates/main.zig.tpl' with { type: 'text' }
import { run, type ZigEnv } from './zig.ts'

const SKILLS_DIR = join('.agents', 'skills')

/** A Zig identifier for the package name: `my-app` → `my_app`. */
export function packageName(dirName: string): string {
	let name = dirName.replace(/[^A-Za-z0-9_]/g, '_')
	if (!/^[A-Za-z_]/.test(name)) name = `_${name}`
	return name
}

export function installSkills(projectDir: string): {
	dir: string
	skills: string[]
} {
	const files = embedProjectSkills()
	const skills = [
		...new Set(Object.keys(files).map((k) => k.split('/')[0]!)),
	].sort()
	const dest = join(projectDir, SKILLS_DIR)
	for (const skill of skills)
		rmSync(join(dest, skill), { recursive: true, force: true })
	for (const [rel, content] of Object.entries(files)) {
		const path = join(dest, rel)
		mkdirSync(dirname(path), { recursive: true })
		writeFileSync(path, content)
	}
	return { dir: SKILLS_DIR, skills }
}

type InitResult = {
	project: string
	created: string[]
	kept: string[]
	skills: string[]
	next: string[]
}

/**
 * Scaffolds a Zig project in `dir`. `zig init --minimal` writes build.zig.zon,
 * so the package fingerprint and minimum_zig_version come from the installed
 * zig rather than from us; build.zig is then replaced with zigdoc's template.
 */
export function initProject(
	zig: ZigEnv,
	dir: string,
	name?: string,
): InitResult {
	for (const f of ['build.zig', 'build.zig.zon'])
		if (existsSync(join(dir, f)))
			throw domainError(
				'project_exists',
				`${f} already exists; init only scaffolds an empty directory.`,
				{
					dir,
				},
			)
	const pkg = packageName(name ?? basename(dir))

	// The fingerprint zig generates is tied to the package name, so run
	// `zig init` in a scratch directory that already has that name.
	const scratch = mkdtempSync(join(tmpdir(), 'zigdoc-init-'))
	try {
		const pkgDir = join(scratch, pkg)
		mkdirSync(pkgDir)
		const proc = run([zig.exe, 'init', '--minimal'], pkgDir)
		if (proc.exitCode !== 0)
			throw domainError('zig_init_failed', '`zig init --minimal` failed.', {
				stderr: proc.stderr,
			})
		writeFileSync(
			join(dir, 'build.zig.zon'),
			readFileSync(join(pkgDir, 'build.zig.zon')),
		)
	} finally {
		rmSync(scratch, { recursive: true, force: true })
	}

	const created = ['build.zig.zon']
	const kept: string[] = []
	const write = (rel: string, content: string, overwrite: boolean) => {
		const path = join(dir, rel)
		if (!overwrite && existsSync(path)) {
			kept.push(rel)
			return
		}
		mkdirSync(dirname(path), { recursive: true })
		writeFileSync(path, content)
		created.push(rel)
	}
	write('build.zig', buildZig.replaceAll('{{name}}', pkg), true)
	write('src/main.zig', mainZig, false)
	write('AGENTS.md', agentsMd, false)
	write('.gitignore', gitignore, false)
	const { skills } = installSkills(dir)
	return {
		project: pkg,
		created,
		kept,
		skills: skills.map((s) => join(SKILLS_DIR, s)),
		next: ['zig build run', 'zig build test'],
	}
}
