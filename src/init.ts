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

type SkillInstall = {
	dir: string
	skills: string[]
	/** Files written: new, or package files brought up to date. */
	written: string[]
	/** Package files already identical. */
	unchanged: string[]
	/** Existing files left as they were (`keep` mode only). */
	kept: string[]
}

/**
 * Writes the package's skill files into `.agents/skills`, one file at a time.
 * Only files the package ships are ever written; anything else in those
 * directories (notes, extra references) is left alone. `update` replaces
 * package files that differ; `keep` never touches an existing file.
 */
export function installSkills(
	projectDir: string,
	mode: 'update' | 'keep' = 'update',
): SkillInstall {
	const files = embedProjectSkills()
	const skills = [
		...new Set(Object.keys(files).map((k) => k.split('/')[0]!)),
	].sort()
	const dest = join(projectDir, SKILLS_DIR)
	const result: SkillInstall = {
		dir: SKILLS_DIR,
		skills,
		written: [],
		unchanged: [],
		kept: [],
	}
	for (const [rel, content] of Object.entries(files).sort(([a], [b]) =>
		a < b ? -1 : a > b ? 1 : 0,
	)) {
		const path = join(dest, rel)
		const shown = join(SKILLS_DIR, rel)
		let current: string | undefined
		try {
			current = readFileSync(path, 'utf8')
		} catch {
			current = undefined
		}
		if (current === content) {
			result.unchanged.push(shown)
			continue
		}
		if (current !== undefined && mode === 'keep') {
			result.kept.push(shown)
			continue
		}
		mkdirSync(dirname(path), { recursive: true })
		writeFileSync(path, content)
		result.written.push(shown)
	}
	return result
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
	const installed = installSkills(dir, 'keep')
	kept.push(...installed.kept)
	return {
		project: pkg,
		created,
		kept,
		skills: installed.skills.map((s) => join(SKILLS_DIR, s)),
		next: ['zig build run', 'zig build test'],
	}
}
