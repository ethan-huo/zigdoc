import { domainError } from '@celados/argc'
import { readFileSync } from 'node:fs'

import type { ShowResult } from './doc-types.ts'

type Exports = {
	memory: WebAssembly.Memory
	alloc: (n: number) => number
	add_file: (pp: number, pl: number, bp: number, bl: number) => number
	register_module: (np: number, nl: number, file: number) => number
	mark_unavailable: (p: number, l: number) => void
	run: (op: number, p: number, l: number) => number
	out_ptr: () => number
	out_len: () => number
}

/** Answers a run's `need` list: reads a file or resolves a module name. */
export type Loader = {
	/** Bytes of a virtual file path, or undefined if it does not exist. */
	file(vpath: string): Uint8Array | undefined
	/** Virtual root-file path of a module name, or undefined if unknown. */
	module(name: string): string | undefined
}

type NeedResult = { status: 'need'; files: string[]; modules: string[] }

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const MAX_ROUNDS = 64

/**
 * One doc.wasm instance. Files are fed on demand: a run that touches an
 * unloaded `@import` answers `need`, the loader supplies those files, and the
 * run repeats. The Walk state only grows, so later queries reuse earlier loads.
 */
export class DocCore {
	private readonly exp: Exports
	private readonly loader: Loader
	private readonly modules = new Set<string>()

	private constructor(exp: Exports, loader: Loader) {
		this.exp = exp
		this.loader = loader
	}

	static async open(wasmPath: string, loader: Loader): Promise<DocCore> {
		const debug = process.env.ZIGDOC_DEBUG === '1'
		let exp!: Exports
		const { instance } = await WebAssembly.instantiate(readFileSync(wasmPath), {
			js: {
				log(level: number, ptr: number, len: number) {
					if (!debug) return
					const msg = decoder.decode(
						new Uint8Array(exp.memory.buffer, ptr, len),
					)
					process.stderr.write(`[doc.wasm L${level}] ${msg}\n`)
				},
			},
		})
		exp = instance.exports as unknown as Exports
		return new DocCore(exp, loader)
	}

	private put(bytes: Uint8Array): number {
		const ptr = this.exp.alloc(Math.max(bytes.length, 1))
		new Uint8Array(this.exp.memory.buffer, ptr, bytes.length).set(bytes)
		return ptr
	}

	/** Feeds a file; returns its index. Upstream Walk requires a trailing newline. */
	addFile(vpath: string, content: Uint8Array): number {
		let bytes = content
		if (bytes.length > 0 && bytes[bytes.length - 1] !== 0x0a) {
			bytes = new Uint8Array(content.length + 1)
			bytes.set(content)
			bytes[content.length] = 0x0a
		}
		const p = encoder.encode(vpath)
		const pp = this.put(p)
		const bp = this.put(bytes)
		const idx = this.exp.add_file(pp, p.length, bp, bytes.length)
		if (idx < 0)
			throw domainError('core_failed', `doc core could not add ${vpath}`)
		return idx
	}

	registerModule(name: string, rootVpath: string): boolean {
		if (this.modules.has(name)) return true
		const bytes = this.loader.file(rootVpath)
		if (!bytes) return false
		const idx = this.addFile(rootVpath, bytes)
		const n = encoder.encode(name)
		this.exp.register_module(this.put(n), n.length, idx)
		this.modules.add(name)
		return true
	}

	private markUnavailable(item: string) {
		const b = encoder.encode(item)
		this.exp.mark_unavailable(this.put(b), b.length)
	}

	private runRaw(op: number, arg: string): unknown {
		const b = encoder.encode(arg)
		let rc: number
		try {
			rc = this.exp.run(op, this.put(b), b.length)
		} catch (err) {
			throw domainError(
				'core_trapped',
				`doc core crashed on ${JSON.stringify(arg)}`,
				{
					cause: String(err),
				},
			)
		}
		if (rc !== 0)
			throw domainError('core_failed', `doc core failed (rc=${rc})`, { arg })
		const out = new Uint8Array(
			this.exp.memory.buffer,
			this.exp.out_ptr(),
			this.exp.out_len(),
		)
		return JSON.parse(decoder.decode(out))
	}

	/** Runs op until it stops asking for files. */
	private runLoaded(op: number, arg: string): unknown {
		for (let round = 0; round < MAX_ROUNDS; round++) {
			const res = this.runRaw(op, arg) as NeedResult | { status?: string }
			if (res.status !== 'need') return res
			const need = res as NeedResult
			for (const vpath of need.files) {
				const bytes = this.loader.file(vpath)
				if (bytes) this.addFile(vpath, bytes)
				else this.markUnavailable(vpath)
			}
			for (const name of need.modules) {
				const root = this.loader.module(name)
				if (!root || !this.registerModule(name, root))
					this.markUnavailable(name)
			}
		}
		throw domainError(
			'core_failed',
			`doc core kept asking for files on ${JSON.stringify(arg)}`,
		)
	}

	show(query: string): ShowResult {
		return this.runLoaded(0, query) as ShowResult
	}

	/** Public-symbol index of every file loaded so far. */
	index(): unknown {
		return this.runRaw(1, '')
	}
}
