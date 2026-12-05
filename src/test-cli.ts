import { expect } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Shared by the CLI-level tests: run the same entry point users install and
// compare normalized output against golden files.

export const REPO = join(import.meta.dir, '..')
const ENTRY = join(REPO, 'src', 'main.ts')
const GOLDEN = join(REPO, 'test', 'golden')

export async function zigdoc(
	args: string[],
	cwd = REPO,
	/** Overrides; `undefined` removes a variable. */
	env: Record<string, string | undefined> = {},
) {
	const merged: Record<string, string | undefined> = { ...process.env, ...env }
	for (const [k, v] of Object.entries(merged))
		if (v === undefined) delete merged[k]
	const proc = Bun.spawn([process.execPath, 'run', ENTRY, ...args], {
		cwd,
		env: merged,
		stdout: 'pipe',
		stderr: 'pipe',
	})
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	])
	return { stdout, stderr, exitCode }
}

const zigEnv = Bun.spawnSync(['zig', 'env'], {
	stdout: 'pipe',
}).stdout.toString()
const ZIG_VERSION = /\.version = "([^"]+)"/.exec(zigEnv)?.[1] ?? ''
const STD_DIR = /\.std_dir = "([^"]+)"/.exec(zigEnv)?.[1] ?? ''

/** Machine-specific paths and the zig version replaced by placeholders. */
function normalize(text: string): string {
	return text
		.replaceAll(STD_DIR, '$STD')
		.replaceAll(REPO, '$REPO')
		.replaceAll(`zig ${ZIG_VERSION}`, 'zig $VERSION')
}

const goldenZig = readFileSync(join(GOLDEN, 'ZIG_VERSION'), 'utf8').trim()

/**
 * Byte-exact comparison only on the Zig release the goldens were recorded
 * with; other releases (master nightly) still run every semantic assertion.
 * `ZIGDOC_UPDATE_GOLDEN=1` rewrites the files.
 */
export function expectGolden(name: string, text: string) {
	const path = join(GOLDEN, `${name}.txt`)
	const actual = normalize(text)
	if (process.env.ZIGDOC_UPDATE_GOLDEN === '1') {
		mkdirSync(GOLDEN, { recursive: true })
		writeFileSync(path, actual)
		return
	}
	if (ZIG_VERSION !== goldenZig) return
	expect(existsSync(path), `missing golden ${path}`).toBe(true)
	expect(actual).toBe(readFileSync(path, 'utf8'))
}
