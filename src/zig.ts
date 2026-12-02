import { domainError } from '@celados/argc'
import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import cfgGlue from '../core/cfg.zig' with { type: 'text' }
import docGlue from '../core/doc.zig' with { type: 'text' }

/** `zig env`, with every path absolute. */
export type ZigEnv = {
	exe: string
	version: string
	libDir: string
	stdDir: string
	globalCacheDir: string
}

/**
 * Bumped when the shape of anything cached under `coreDir` changes without a
 * glue change (for example the std index rows written by the host).
 */
const INDEX_FORMAT = 2

/** Path env vars zig reads; children run in other directories, so they must be absolute. */
const ZIG_PATH_VARS = [
	'ZIG_LIB_DIR',
	'ZIG_GLOBAL_CACHE_DIR',
	'ZIG_LOCAL_CACHE_DIR',
] as const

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
	// Bun.spawn snapshots the environment at startup; pass the live one so
	// the absolutized ZIG_* paths reach the child.
	const proc = Bun.spawnSync(cmd, {
		cwd,
		env: process.env,
		stdout: 'pipe',
		stderr: 'pipe',
	})
	return {
		exitCode: proc.exitCode,
		stdout: proc.stdout.toString(),
		stderr: proc.stderr.toString().trim(),
	}
}

/**
 * Makes zig's path env vars absolute against the invocation cwd, so the
 * `zig` children zigdoc runs from the build root or a scratch dir see the same
 * paths the user meant.
 */
function absolutizeZigEnv() {
	for (const name of ZIG_PATH_VARS) {
		const value = process.env[name]
		if (value) process.env[name] = resolve(value)
	}
}

export function detectZig(): ZigEnv {
	absolutizeZigEnv()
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
		globalCacheDir: zonString(zon, 'global_cache_dir'),
	}
	if (
		!env.exe ||
		!env.version ||
		!env.libDir ||
		!env.stdDir ||
		!env.globalCacheDir
	)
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
	return {
		exe: resolve(env.exe),
		version: env.version,
		libDir: resolve(env.libDir),
		stdDir: resolve(env.stdDir),
		globalCacheDir: resolve(env.globalCacheDir),
	}
}

function cacheRoot(): string {
	const base = process.env.XDG_CACHE_HOME || join(homedir(), '.cache')
	return join(base, 'zigdoc')
}

type CoreKind = 'doc' | 'cfg'

const BUILD_ARGS = [
	'build-exe',
	'-target',
	'wasm32-freestanding',
	'-O',
	'ReleaseSmall',
	'-fno-entry',
	'-rdynamic',
]

const coreDirs = new Map<string, string>()

/**
 * Cache directory for one zig install and one revision of everything a core
 * is built from: the glue, the upstream walker it links, the compile flags
 * and the index format. Two installs that report the same version (a dev
 * build, a patched lib dir) never share a core.
 */
export function coreDir(zig: ZigEnv): string {
	const cached = coreDirs.get(zig.libDir)
	if (cached) return cached
	let libDir = zig.libDir
	try {
		libDir = realpathSync(zig.libDir)
	} catch {
		// Keep the reported path; ensureCore reports a missing walker.
	}
	const upstream = ['Walk.zig', 'Decl.zig'].map((f) => {
		try {
			return readFileSync(join(libDir, 'docs', 'wasm', f), 'utf8')
		} catch {
			return ''
		}
	})
	const key = [
		docGlue,
		cfgGlue,
		libDir,
		...upstream,
		BUILD_ARGS.join(' '),
		String(INDEX_FORMAT),
	].join('\0')
	const dir = join(cacheRoot(), zig.version, Bun.hash(key).toString(36))
	coreDirs.set(zig.libDir, dir)
	return dir
}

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
			[zig.exe, ...BUILD_ARGS, ...modules, `-femit-bin=${out}`],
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
