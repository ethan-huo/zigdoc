import {
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from 'node:fs'
import { basename, dirname, join, posix, relative } from 'node:path'

import type { ShowResult, SymbolIndex } from './doc-types.ts'
import type { Hit } from './search.ts'

import { DocCore, type Loader } from './doc-core.ts'
import {
	describeSource,
	findBuildRoot,
	loadModuleGraph,
	type ModuleGraph,
	type ModuleNode,
} from './project.ts'
import { parsePath, unspell } from './query-syntax.ts'
import { coreDir, detectZig, ensureCore, type ZigEnv } from './zig.ts'

const STD_ROOT = 'std/std.zig'

/**
 * Separates an import name from the id of the module it resolves to. Walk
 * keeps one global name → module table, so each project file's
 * `@import("name")` is rewritten to `@import("name\x1f<id>")` through its own
 * module's import table; output strips the suffix again.
 */
const MANGLE = '\x1f'
const MANGLED_RAW = /\x1f\d+/g
const MANGLED_SRC = /\\x1f\d+/g
const IMPORT = /@import\(\s*"((?:[^"\\\n]|\\.)*)"\s*\)/g
/** Project files live under `@<module id>/<path below the module root dir>`. */
const MODULE_VPATH = /^@(\d+)\/(.*)$/
const OPTIONS_FILE = 'options.zig'

function demangle(s: string): string {
	return s.replace(MANGLED_RAW, '').replace(MANGLED_SRC, '')
}

/** Search indexes, and why the project's own index is missing when it is. */
type Indexes = { indexes: SymbolIndex[]; projectError?: string }

/**
 * Everything one zigdoc invocation shares: the zig install, the doc core with
 * the files it has loaded so far, and (when a query leaves std) the project's
 * module graph. std files use virtual paths `std/...`; a project module's
 * files use `@<id>/...`, so the same file reached from two modules is two
 * files with two import tables, as the compiler sees it.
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

	private moduleOf(vpath: string): [ModuleNode, string] | undefined {
		const m = MODULE_VPATH.exec(vpath)
		const node = m && this.graph?.nodes.get(Number(m[1]))
		return node ? [node, m[2]!] : undefined
	}

	/** Absolute path of a virtual path, for display and reading. */
	diskPath(vpath: string): string {
		if (vpath.startsWith('std/')) return join(this.zig.stdDir, vpath.slice(4))
		const owned = this.moduleOf(vpath)
		if (!owned) return vpath
		const [node, rest] = owned
		switch (node.source.kind) {
			case 'file':
				return join(dirname(node.source.root), rest)
			case 'options':
				return `${rest} ${describeSource(node.source)}`
			default:
				return vpath
		}
	}

	private rootVpath(id: number): string | undefined {
		const node = this.graph?.nodes.get(id)
		if (!node) return undefined
		if (node.source.kind === 'file')
			return `@${id}/${basename(node.source.root)}`
		if (node.source.kind === 'options') return `@${id}/${OPTIONS_FILE}`
		return undefined
	}

	private readFile(vpath: string): Uint8Array | undefined {
		if (vpath.startsWith('std/')) {
			try {
				return readFileSync(this.diskPath(vpath))
			} catch {
				return undefined
			}
		}
		const owned = this.moduleOf(vpath)
		if (!owned) return undefined
		const [node, rest] = owned
		let text: string
		if (node.source.kind === 'options' && rest === OPTIONS_FILE)
			text = node.source.contents
		else if (node.source.kind === 'file')
			try {
				text = readFileSync(this.diskPath(vpath), 'utf8')
			} catch {
				return undefined
			}
		else return undefined
		const rewritten = text.replace(IMPORT, (whole, name: string) => {
			const target = node.imports.get(name)
			return target === undefined ? whole : `@import("${name}\\x1f${target}")`
		})
		return new TextEncoder().encode(rewritten)
	}

	private loader(): Loader {
		return {
			file: (vpath) => this.readFile(vpath),
			module: (name) => {
				if (name === 'std') return STD_ROOT
				const sep = name.lastIndexOf(MANGLE)
				return sep < 0 ? undefined : this.rootVpath(Number(name.slice(sep + 1)))
			},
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
			...(graph ? [...graph.heads.keys()].filter((n) => n !== 'std') : []),
		]
	}

	private async docCore(): Promise<DocCore> {
		if (this.core) return this.core
		this.core = await DocCore.open(ensureCore(this.zig, 'doc'), this.loader())
		this.core.registerModule('std', STD_ROOT)
		return this.core
	}

	/** Strips mangled import names and maps project vpaths to disk paths. */
	private present<T>(value: T): T {
		const walk = (v: unknown, key?: string): unknown => {
			if (typeof v === 'string')
				return key === 'file' && v.startsWith('@')
					? this.diskPath(v)
					: demangle(v)
			if (Array.isArray(v)) return v.map((x) => walk(x))
			if (v && typeof v === 'object')
				return Object.fromEntries(
					Object.entries(v).map(([k, x]) => [k, walk(x, k)]),
				)
			return v
		}
		return walk(value) as T
	}

	async show(segments: string[]): Promise<ShowResult> {
		const head = unspell(segments[0] ?? '')
		const core = await this.docCore()
		const path = [...segments]
		if (head !== 'std') {
			const graph = await this.project()
			const entry = graph?.heads.get(head)
			const node = entry && graph?.nodes.get(entry.module)
			if (!node) return { status: 'no_module', module: head }
			const source = describeSource(node.source)
			if (node.source.kind === 'generated' || node.source.kind === 'unresolved')
				return {
					status: 'unavailable',
					module: head,
					reason: node.source.kind,
					source,
				}
			const name = `${head}${MANGLE}${node.id}`
			if (!core.registerModule(name, this.rootVpath(node.id)!))
				return {
					status: 'unavailable',
					module: head,
					reason: 'missing_file',
					source,
				}
			path[0] = name
		}
		return this.present(core.show(path.join('\n')))
	}

	/**
	 * Keeps the hits whose path resolves back to the same declaration, so a
	 * suggestion is always a query that works.
	 */
	async roundTrips(hits: Hit[]): Promise<Hit[]> {
		const kept: Hit[] = []
		for (const hit of hits) {
			const segments = parsePath(hit.fqn)
			if (!segments) continue
			const r = await this.show(segments)
			if (
				r.status === 'found' &&
				this.diskPath(r.decl.file) === this.diskPath(hit.file) &&
				r.decl.line === hit.line
			)
				kept.push(hit)
		}
		return kept
	}

	/** Public symbols of std, built once per zig install and core revision. */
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
		if (!graph || graph.nodes.size === 0) return undefined
		const core = await DocCore.open(ensureCore(this.zig, 'doc'), this.loader())
		// Query heads first: a module's first registered name names its FQNs.
		for (const [name, head] of graph.heads) {
			const root = this.rootVpath(head.module)
			if (root) core.registerModule(`${name}${MANGLE}${head.module}`, root)
		}
		for (const node of graph.nodes.values())
			for (const [name, target] of node.imports) {
				const root = this.rootVpath(target)
				if (root) core.registerModule(`${name}${MANGLE}${target}`, root)
			}
		const queue = [...graph.nodes.keys()]
			.map((id) => this.rootVpath(id))
			.filter((v): v is string => v !== undefined)
		const seen = new Set(queue)
		while (queue.length > 0) {
			const file = queue.shift()!
			const bytes = this.readFile(file)
			if (!bytes) continue
			core.addFile(file, bytes)
			for (const m of new TextDecoder().decode(bytes).matchAll(IMPORT)) {
				const target = m[1]!
				if (!target.endsWith('.zig')) continue
				const next = posix.normalize(posix.join(posix.dirname(file), target))
				if (
					!seen.has(next) &&
					this.moduleOf(next)?.[0].id === this.moduleOf(file)?.[0].id
				) {
					seen.add(next)
					queue.push(next)
				}
			}
		}
		const index = core.index() as SymbolIndex
		const keep = index.files.map((f) => f.startsWith('@'))
		return this.present({
			files: index.files.map((f) => (f.startsWith('@') ? this.diskPath(f) : f)),
			decls: index.decls.filter((d) => keep[d[2]]),
		})
	}

	/** std plus, inside a build project, the project's modules. */
	async allIndexes(): Promise<Indexes> {
		const std = await this.stdIndex()
		try {
			const project = await this.projectIndex()
			return { indexes: project ? [std, project] : [std] }
		} catch (err) {
			// A broken build.zig must not break std search, but the caller
			// says that project results are missing.
			const detail = errorSummary(err)
			return { indexes: [std], projectError: detail }
		}
	}
}

/** One line on why a step failed: argc's detail plus zig's first error. */
function errorSummary(err: unknown): string {
	if (err && typeof err === 'object' && 'envelope' in err) {
		const env = (err as { envelope: Record<string, unknown> }).envelope
		const zigError =
			typeof env.stderr === 'string'
				? env.stderr.split('\n').find((l) => l.includes('error:'))
				: undefined
		return [env.detail, zigError?.trim()].filter(Boolean).join(' ')
	}
	return err instanceof Error ? err.message : String(err)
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
