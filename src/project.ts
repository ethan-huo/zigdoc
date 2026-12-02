import { domainError } from '@celados/argc'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'

import { ensureCore, run, type ZigEnv } from './zig.ts'

type RootPath =
	| { kind: 'source_path'; pkg_root: string | null; sub_path: string }
	| { kind: 'relative'; base: string; sub_path: string }
	| { kind: 'generated' }
	| null

type CfgModule = {
	id: number
	root: RootPath
	imports: { name: string; module: number }[]
}

type CfgOutput = {
	roots: { name: string; module: number }[]
	modules: CfgModule[]
}

/** Module name → absolute root source file, as `@import("<name>")` sees it. */
export type ModuleGraph = {
	buildRoot: string
	modules: Map<string, string>
}

export function findBuildRoot(start: string): string | undefined {
	let dir = resolve(start)
	for (;;) {
		if (existsSync(join(dir, 'build.zig'))) return dir
		const parent = dirname(dir)
		if (parent === dir) return undefined
		dir = parent
	}
}

type CfgExports = {
	memory: WebAssembly.Memory
	alloc: (n: number) => number
	parse_config: (p: number, l: number) => number
	out_ptr: () => number
	out_len: () => number
}

async function parseConfiguration(
	zig: ZigEnv,
	bytes: Uint8Array,
): Promise<CfgOutput> {
	const wasm = ensureCore(zig, 'cfg')
	const { instance } = await WebAssembly.instantiate(readFileSync(wasm), {})
	const exp = instance.exports as unknown as CfgExports
	const ptr = exp.alloc(Math.max(bytes.length, 1))
	new Uint8Array(exp.memory.buffer, ptr, bytes.length).set(bytes)
	const rc = exp.parse_config(ptr, bytes.length)
	if (rc !== 0)
		throw domainError(
			'build_config_unreadable',
			'cfg core could not read the build configuration.',
			{
				rc,
			},
		)
	const out = new Uint8Array(exp.memory.buffer, exp.out_ptr(), exp.out_len())
	return JSON.parse(new TextDecoder().decode(out)) as CfgOutput
}

function rootFile(
	zig: ZigEnv,
	buildRoot: string,
	root: RootPath,
): string | undefined {
	if (!root) return undefined
	switch (root.kind) {
		case 'source_path':
			// Maker.zig: a package root is joined onto the cwd of `zig build`.
			return root.pkg_root === null
				? join(buildRoot, root.sub_path)
				: resolve(buildRoot, root.pkg_root, root.sub_path)
		case 'relative':
			switch (root.base) {
				case 'build_root':
				case 'cwd':
					return resolve(buildRoot, root.sub_path)
				case 'zig_lib':
					return join(zig.libDir, root.sub_path)
				default:
					return isAbsolute(root.sub_path) ? root.sub_path : undefined
			}
		case 'generated':
			return undefined
	}
}

/**
 * Runs the configure phase of `zig build` (no compilation) and maps every
 * module name reachable from a compile step to its root file. Names are global
 * here, as in Autodoc: when two edges share a name, the one nearer a compile
 * step's root wins.
 */
export async function loadModuleGraph(
	zig: ZigEnv,
	buildRoot: string,
): Promise<ModuleGraph> {
	const proc = run([zig.exe, 'build', '--print-configuration-path'], buildRoot)
	if (proc.exitCode !== 0)
		throw domainError(
			'build_configure_failed',
			'`zig build --print-configuration-path` failed.',
			{
				build_root: buildRoot,
				stderr: proc.stderr,
			},
		)
	const cfgPath = resolve(buildRoot, proc.stdout.trim())
	const cfg = await parseConfiguration(zig, readFileSync(cfgPath))

	const byId = new Map(cfg.modules.map((m) => [m.id, m]))
	const modules = new Map<string, string>()
	const queue: { name: string; id: number }[] = cfg.roots.map((r) => ({
		name: r.name,
		id: r.module,
	}))
	const visited = new Set<number>()
	while (queue.length > 0) {
		const { name, id } = queue.shift()!
		const mod = byId.get(id)
		if (!mod) continue
		const file = rootFile(zig, buildRoot, mod.root)
		if (file && !modules.has(name)) modules.set(name, file)
		if (visited.has(id)) continue
		visited.add(id)
		for (const imp of mod.imports)
			queue.push({ name: imp.name, id: imp.module })
	}
	return { buildRoot, modules }
}
