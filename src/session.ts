import {
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

import type { ShowResult, SymbolIndex } from './doc-types.ts'

import { DocCore, type Loader } from './doc-core.ts'
import { findBuildRoot, loadModuleGraph, type ModuleGraph } from './project.ts'
import { coreDir, detectZig, ensureCore, type ZigEnv } from './zig.ts'

const STD_ROOT = 'std/std.zig'

/**
 * Everything one zigdoc invocation shares: the zig install, the doc core with
 * the files it has loaded so far, and (when a query leaves std) the project's
 * module graph. std files use virtual paths `std/...`; project files use
 * absolute paths, which `@import` resolution handles the same way.
 */
export class Session {
	readonly zig: ZigEnv
	readonly cwd: string
	private graph: ModuleGraph | undefined | null = null
	private core: DocCore | undefined

	constructor(cwd: string, zig: ZigEnv = detectZig()) {
		this.zig = zig
		this.cwd = cwd
	}

	/** Absolute path of a virtual path, for display and reading. */
	diskPath(vpath: string): string {
		return vpath.startsWith('std/')
			? join(this.zig.stdDir, vpath.slice(4))
			: vpath
	}

	private readFile(vpath: string): Uint8Array | undefined {
		if (!vpath.startsWith('std/') && !isAbsolute(vpath)) return undefined
		try {
			return readFileSync(this.diskPath(vpath))
		} catch {
			return undefined
		}
	}

	private loader(): Loader {
		return {
			file: (vpath) => this.readFile(vpath),
			module: (name) =>
				name === 'std' ? STD_ROOT : this.graph?.modules.get(name),
		}
	}

	/** The project's module graph, configured once per invocation. */
	async project(): Promise<ModuleGraph | undefined> {
		if (this.graph !== null) return this.graph
		const root = findBuildRoot(this.cwd)
		this.graph = root ? await loadModuleGraph(this.zig, root) : undefined
		return this.graph
	}

	/** Module names a query may start with. */
	async moduleNames(): Promise<string[]> {
		const graph = await this.project()
		return [
			'std',
			...(graph ? [...graph.modules.keys()].filter((n) => n !== 'std') : []),
		]
	}

	private async docCore(): Promise<DocCore> {
		if (this.core) return this.core
		this.core = await DocCore.open(ensureCore(this.zig, 'doc'), this.loader())
		this.core.registerModule('std', STD_ROOT)
		return this.core
	}

	async show(query: string): Promise<ShowResult> {
		const head = query.split('.')[0] ?? ''
		const core = await this.docCore()
		if (head !== 'std') {
			const graph = await this.project()
			const root = graph?.modules.get(head)
			if (!root) return { status: 'no_module', module: head }
			core.registerModule(head, root)
		}
		return core.show(query)
	}

	/** Public symbols of std, built once per zig version and core revision. */
	async stdIndex(): Promise<SymbolIndex> {
		const cachePath = join(coreDir(this.zig), 'std-index.json')
		try {
			return JSON.parse(readFileSync(cachePath, 'utf8')) as SymbolIndex
		} catch {
			// Cache miss: walk all of std below.
		}
		process.stderr.write(
			`zigdoc: indexing std for zig ${this.zig.version} (one-time)...\n`,
		)
		const core = await DocCore.open(ensureCore(this.zig, 'doc'), this.loader())
		const files = listZigFiles(this.zig.stdDir)
		// Root first so its file index and module registration come first.
		core.registerModule('std', STD_ROOT)
		for (const abs of files) {
			const vpath = `std/${relative(this.zig.stdDir, abs)}`
			const bytes = this.readFile(vpath)
			if (bytes) core.addFile(vpath, bytes)
		}
		const index = core.index() as SymbolIndex
		mkdirSync(dirname(cachePath), { recursive: true })
		const tmp = `${cachePath}.${process.pid}.tmp`
		writeFileSync(tmp, JSON.stringify(index))
		renameSync(tmp, cachePath)
		return index
	}

	/** Public symbols of the project's own modules (not cached: sources change). */
	async projectIndex(): Promise<SymbolIndex | undefined> {
		const graph = await this.project()
		if (!graph || graph.modules.size === 0) return undefined
		const core = await DocCore.open(ensureCore(this.zig, 'doc'), this.loader())
		for (const [name, root] of graph.modules) core.registerModule(name, root)
		const queue = [...graph.modules.values()]
		const seen = new Set(queue)
		while (queue.length > 0) {
			const file = queue.shift()!
			const bytes = this.readFile(file)
			if (!bytes) continue
			core.addFile(file, bytes)
			for (const m of new TextDecoder()
				.decode(bytes)
				.matchAll(/@import\(\s*"([^"]+)"\s*\)/g)) {
				const target = m[1]!
				const next = target.endsWith('.zig')
					? resolve(dirname(file), target)
					: graph.modules.get(target)
				if (next && !seen.has(next)) {
					seen.add(next)
					queue.push(next)
				}
			}
		}
		const index = core.index() as SymbolIndex
		const keep = index.files.map((f) => isAbsolute(f))
		return { files: index.files, decls: index.decls.filter((d) => keep[d[2]]) }
	}

	/** std plus, inside a build project, the project's modules. */
	async allIndexes(): Promise<SymbolIndex[]> {
		const std = await this.stdIndex()
		let project: SymbolIndex | undefined
		try {
			project = await this.projectIndex()
		} catch {
			// A broken build.zig must not break std search.
			project = undefined
		}
		return project ? [std, project] : [std]
	}
}

function listZigFiles(dir: string, acc: string[] = []): string[] {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name)
		if (entry.isDirectory()) listZigFiles(full, acc)
		else if (
			entry.isFile() &&
			entry.name.endsWith('.zig') &&
			!entry.name.endsWith('test.zig')
		)
			acc.push(full)
	}
	return acc
}
