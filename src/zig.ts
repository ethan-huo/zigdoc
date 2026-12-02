import { domainError } from '@celados/argc'
import {
	existsSync,
	mkdirSync,
	renameSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import cfgGlue from '../core/cfg.zig' with { type: 'text' }
import docGlue from '../core/doc.zig' with { type: 'text' }

export type ZigEnv = {
	exe: string
	version: string
	libDir: string
	stdDir: string
}

/** Oldest Zig whose docs/wasm walker and build Configuration format we target. */
const MIN_ZIG: [number, number] = [0, 17]

function zonString(zon: string, key: string): string | undefined {
	const m = new RegExp(`\\.${key}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(zon)
	return m?.[1]?.replace(/\\(.)/g, '$1')
}

/** Runs a command to completion with captured, decoded output. */
export function run(
	cmd: string[],
	cwd?: string,
): { exitCode: number; stdout: string; stderr: string } {
	const proc = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' })
	return {
		exitCode: proc.exitCode,
		stdout: proc.stdout.toString(),
		stderr: proc.stderr.toString().trim(),
	}
}

export function detectZig(): ZigEnv {
	let proc: ReturnType<typeof run>
	try {
		proc = run(['zig', 'env'])
	} catch {
		throw domainError(
			'zig_not_found',
			'zigdoc runs the `zig` on PATH; none was found.',
		)
	}
	if (proc.exitCode !== 0) throw domainError('zig_env_failed', proc.stderr)
	const zon = proc.stdout
	const env = {
		exe: zonString(zon, 'zig_exe'),
		version: zonString(zon, 'version'),
		libDir: zonString(zon, 'lib_dir'),
		stdDir: zonString(zon, 'std_dir'),
	}
	if (!env.exe || !env.version || !env.libDir || !env.stdDir)
		throw domainError('zig_env_unreadable', 'Unexpected `zig env` output.', {
			output: zon,
		})
	const [major = 0, minor = 0] = env.version.split(/[.-]/).map(Number)
	if (major < MIN_ZIG[0] || (major === MIN_ZIG[0] && minor < MIN_ZIG[1]))
		throw domainError(
			'zig_too_old',
			`zigdoc needs Zig ${MIN_ZIG.join('.')} or newer.`,
			{
				zig: env.version,
			},
		)
	return env as ZigEnv
}

function cacheRoot(): string {
	const base = process.env.XDG_CACHE_HOME || join(homedir(), '.cache')
	return join(base, 'zigdoc')
}

/** Cache directory for one Zig version and one revision of the glue sources. */
export function coreDir(zig: ZigEnv): string {
	const hash = Bun.hash(docGlue + '\0' + cfgGlue).toString(36)
	return join(cacheRoot(), zig.version, hash)
}

type CoreKind = 'doc' | 'cfg'

const glue: Record<CoreKind, string> = { doc: docGlue, cfg: cfgGlue }

/**
 * Returns the path of `<kind>.wasm`, compiling it with the user's zig on a
 * cache miss. The upstream walker comes from the same lib dir as std, so the
 * doc core always parses the std it documents.
 */
export function ensureCore(zig: ZigEnv, kind: CoreKind): string {
	const dir = coreDir(zig)
	const wasm = join(dir, `${kind}.wasm`)
	if (existsSync(wasm)) return wasm
	mkdirSync(dir, { recursive: true })

	const walk = join(zig.libDir, 'docs', 'wasm', 'Walk.zig')
	if (kind === 'doc' && !existsSync(walk))
		throw domainError(
			'zig_docs_missing',
			'This Zig install has no lib/zig/docs/wasm (the Autodoc sources zigdoc builds on). Install an official Zig build.',
			{ expected: walk },
		)

	const tmp = join(dir, `.${kind}-${process.pid}-${Date.now()}`)
	mkdirSync(tmp, { recursive: true })
	try {
		const src = join(tmp, `${kind}.zig`)
		writeFileSync(src, glue[kind])
		const out = join(tmp, `${kind}.wasm`)
		const modules =
			kind === 'doc'
				? ['--dep', 'Walk', `-Mroot=${src}`, `-MWalk=${walk}`]
				: [`-Mroot=${src}`]
		process.stderr.write(
			`zigdoc: building ${kind} core for zig ${zig.version} (one-time)...\n`,
		)
		const proc = run(
			[
				zig.exe,
				'build-exe',
				'-target',
				'wasm32-freestanding',
				'-O',
				'ReleaseSmall',
				'-fno-entry',
				'-rdynamic',
				...modules,
				`-femit-bin=${out}`,
			],
			tmp,
		)
		if (proc.exitCode !== 0)
			throw domainError(
				'core_build_failed',
				`zig could not build the ${kind} core.`,
				{
					zig: zig.version,
					stderr: proc.stderr,
				},
			)
		renameSync(out, wasm)
	} finally {
		rmSync(tmp, { recursive: true, force: true })
	}
	return wasm
}
