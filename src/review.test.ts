// Regressions from the PR #1 review: one block per finding, all on
// test/fixtures (app depends on dep_pkg; both have a module named `shared`).
import { beforeAll, describe, expect, test } from 'bun:test'
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ShowResult } from './doc-types.ts'

import { REPO, zigdoc } from './test-cli.ts'
import { coreDir, type ZigEnv } from './zig.ts'

const APP = join(REPO, 'test', 'fixtures', 'app')

type Shown = { query: string; result: ShowResult }[]

async function showJson(query: string, cwd = APP, env = {}) {
	const r = await zigdoc(['show', query, '--format', 'json'], cwd, env)
	return { ...r, results: JSON.parse(r.stdout) as Shown }
}

beforeAll(() => {
	// `cachemod` is rooted in the local cache, which git does not track.
	mkdirSync(join(APP, '.zig-cache'), { recursive: true })
	writeFileSync(
		join(APP, '.zig-cache', 'cached.zig'),
		'pub const answer = 42;\n',
	)
})

describe('1 · imports resolve through the importing module', () => {
	test('a dependency\'s @import("shared") is the dependency\'s own module', async () => {
		const r = await zigdoc(['show', 'dep_pkg.boolAlias, shared.which'], APP)
		expect(r.exitCode, r.stderr).toBe(0)
		const [dep, app] = r.stdout.split('\n\n')
		expect(dep).toContain('const which = "DEPENDENCY"')
		expect(dep).toContain('dep_pkg/src/shared.zig')
		// The query head prefers the root package's module of that name.
		expect(app).toContain('const which = "APP"')
	})

	test('modules names the conflict and which one queries use', async () => {
		const r = await zigdoc(['modules'], APP)
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain('conflicts:')
		expect(r.stdout).toMatch(
			/app\/src\/shared\.zig \(queries use this: root package\)/,
		)
		expect(r.stdout).toContain('dep_pkg/src/shared.zig (dependency')
	})
})

describe('2 · type functions with several possible results', () => {
	test('the function lists every container it may return', async () => {
		const r = await zigdoc(['show', 'dep_pkg.Variant'], APP)
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain(
			'Variant returns one of 2 containers depending on its arguments',
		)
		expect(r.stdout).toContain('is_true')
		expect(r.stdout).toContain('is_false')
	})

	test('a member lookup through it is ambiguous, not missing or wrong', async () => {
		const { exitCode, results } = await showJson(
			'dep_pkg.(Variant.is_true, VariantTrue.is_false)',
		)
		expect(exitCode).toBe(1)
		for (const { result } of results) {
			expect(result.status).toBe('ambiguous')
			if (result.status === 'ambiguous') {
				expect(result.variants).toHaveLength(2)
				expect(result.variants.map((v) => v.members)).toEqual([
					['is_true'],
					['is_false'],
				])
			}
		}
	})

	test('a member every variant declares the same way resolves', async () => {
		// EnumIndexer returns one of four structs; all have `indexOf(e: E) usize`,
		// but `count` has a different value in each.
		const { results } = await showJson(
			'std.enums.EnumIndexer.(indexOf, count)',
			REPO,
		)
		expect(results.map((r) => r.result.status)).toEqual(['found', 'ambiguous'])
	})

	test('a recursive return to itself is not a second shape', async () => {
		// std.ArrayList → Aligned(T, null), whose body may `return Aligned(T, null)`.
		const { results } = await showJson('std.ArrayList.append', REPO)
		expect(results[0]!.result.status).toBe('found')
	})
})

describe('6 · cache-rooted and generated modules', () => {
	test('a .local_cache root resolves through the build root cache', async () => {
		// CI's setup-zig points ZIG_LOCAL_CACHE_DIR elsewhere; test the default.
		const r = await zigdoc(['show', 'cachemod.answer'], APP, {
			ZIG_LOCAL_CACHE_DIR: undefined,
		})
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain('const answer = 42')
	})

	test('ZIG_LOCAL_CACHE_DIR moves the local cache', async () => {
		const cache = mkdtempSync(join(tmpdir(), 'zigdoc-local-cache-'))
		try {
			writeFileSync(join(cache, 'cached.zig'), 'pub const answer = 7;\n')
			const r = await zigdoc(['show', 'cachemod.answer'], APP, {
				ZIG_LOCAL_CACHE_DIR: cache,
			})
			expect(r.exitCode, r.stderr).toBe(0)
			expect(r.stdout).toContain('const answer = 7')
		} finally {
			rmSync(cache, { recursive: true, force: true })
		}
	}, 60_000)

	test('a cache root that does not exist yet is reported, not no_module', async () => {
		const cache = mkdtempSync(join(tmpdir(), 'zigdoc-empty-cache-'))
		try {
			const { results } = await showJson('cachemod.answer', APP, {
				ZIG_LOCAL_CACHE_DIR: cache,
			})
			expect(results[0]!.result).toMatchObject({
				status: 'unavailable',
				module: 'cachemod',
				reason: 'missing_file',
			})
		} finally {
			rmSync(cache, { recursive: true, force: true })
		}
	}, 60_000)

	test('b.addOptions keeps its module and its configured source', async () => {
		const r = await zigdoc(['show', 'build_options.tracing, app.trace'], APP, {
			ZIG_LOCAL_CACHE_DIR: undefined,
		})
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain('const tracing: bool = true')
		expect(r.stdout).toContain('(generated by b.addOptions)')
		const m = await zigdoc(['modules'], APP)
		expect(m.stdout).toContain('build_options: b.addOptions')
	})
})

describe('4 · core cache key', () => {
	function fakeZig(libDir: string): ZigEnv {
		return {
			exe: 'zig',
			version: '0.17.1',
			libDir,
			stdDir: join(libDir, 'std'),
			globalCacheDir: tmpdir(),
		}
	}

	test('depends on the real lib dir and the upstream walker sources', () => {
		const root = mkdtempSync(join(tmpdir(), 'zigdoc-key-'))
		try {
			const libs = ['a', 'b'].map((n) => {
				const lib = join(root, n)
				mkdirSync(join(lib, 'docs', 'wasm'), { recursive: true })
				writeFileSync(join(lib, 'docs', 'wasm', 'Walk.zig'), 'walk\n')
				writeFileSync(join(lib, 'docs', 'wasm', 'Decl.zig'), 'decl\n')
				return lib
			})
			const [a, b] = libs as [string, string]
			const link = join(root, 'link')
			symlinkSync(a, link)
			// Same version string, different installs: different cores.
			expect(coreDir(fakeZig(a))).not.toBe(coreDir(fakeZig(b)))
			// A symlink to the same install shares its core.
			expect(coreDir(fakeZig(link))).toBe(coreDir(fakeZig(a)))
			const c = join(root, 'c')
			mkdirSync(join(c, 'docs', 'wasm'), { recursive: true })
			writeFileSync(join(c, 'docs', 'wasm', 'Walk.zig'), 'patched walk\n')
			writeFileSync(join(c, 'docs', 'wasm', 'Decl.zig'), 'decl\n')
			expect(coreDir(fakeZig(c))).not.toBe(coreDir(fakeZig(a)))
		} finally {
			rmSync(root, { recursive: true, force: true })
		}
	})
})

describe('5 · relative zig paths', () => {
	test('a relative ZIG_LIB_DIR resolves against the invocation cwd', async () => {
		// `lib` exists only in the cwd (a link to the real lib dir); resolved
		// against the build root, where `zig build` runs, it would not.
		const env = Bun.spawnSync(['zig', 'env'], {
			stdout: 'pipe',
		}).stdout.toString()
		const libDir = /\.lib_dir = "([^"]+)"/.exec(env)![1]!
		const cwd = join(APP, '.zig-cache', `zigdoc-rel-${process.pid}`)
		mkdirSync(cwd, { recursive: true })
		symlinkSync(libDir, join(cwd, 'lib'))
		try {
			const r = await zigdoc(['show', 'dep_pkg.Stack.pop, std.mem.eql'], cwd, {
				ZIG_LIB_DIR: 'lib',
			})
			expect(r.exitCode, r.stderr).toBe(0)
			expect(r.stdout).toContain('fn pop(self: *Self) ?T')
			expect(r.stdout).toContain('fn eql(comptime T: type')
		} finally {
			rmSync(cwd, { recursive: true, force: true })
		}
	}, 60_000)
})

describe('7 · suggestions round-trip', () => {
	test('a same-name hit that does not resolve back is dropped', async () => {
		// dep_pkg.Local is the struct in root.zig (marker = 99); Local.zig
		// (marker = 42) is imported privately and has no public path.
		const r = await zigdoc(['show', 'dep_pkg.marker'], APP)
		expect(r.exitCode).toBe(1)
		expect(r.stdout).toContain('dep_pkg.Local.marker  const marker = 99')
		expect(r.stdout).not.toContain('const marker = 42')
	})
})

describe('8 · search without the project index', () => {
	test('keeps std hits and says the project part is missing', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'zigdoc-broken-'))
		try {
			writeFileSync(join(dir, 'build.zig'), 'pub fn build(b: *Build) void {}\n')
			const text = await zigdoc(['search', 'ArrayList'], dir)
			expect(text.exitCode, text.stderr).toBe(0)
			expect(text.stdout).toContain('std.ArrayList')
			expect(text.stdout).toContain(
				'warning: std only — the build project could not be indexed',
			)
			const json = await zigdoc(
				['search', 'ArrayList', '--format', 'json'],
				dir,
			)
			const out = JSON.parse(json.stdout) as {
				hits: unknown[]
				project?: { indexed: boolean; error: string }
			}
			expect(out.hits.length).toBeGreaterThan(0)
			expect(out.project?.indexed).toBe(false)
			expect(out.project?.error).toContain('build')
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	}, 60_000)
})

describe('9 · query segments', () => {
	test('a quoted identifier with a dot is one segment', async () => {
		const r = await zigdoc(['show', 'dep_pkg.Quoted.@"one.two"'], APP)
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain('const @"one.two" = 99')
	})

	test('a decl named like a primitive is found with or without quotes', async () => {
		const { results } = await showJson(
			'std.Target.x86.cpu.(i386, @"i486"), std.crypto.@"25519".field.Fe',
			REPO,
		)
		expect(results.map((r) => r.result.status)).toEqual([
			'found',
			'found',
			'found',
		])
	})

	test('an empty segment is a syntax error, not a lookup', async () => {
		const r = await zigdoc(['show', 'std..(a, b)'])
		expect(r.exitCode).toBe(1)
		expect(r.stderr).toContain('code: bad_query')
	})
})

describe('10 · alias cycles', () => {
	test('every cyclic shape answers `cycle` instead of hanging', async () => {
		const { results } = await showJson(
			'dep_pkg.cycles.(CycA, CycB, CycUse, CycSelf, Loop.Again)',
		)
		expect(results.map((r) => r.result.status)).toEqual([
			'cycle',
			'cycle',
			'cycle',
			'cycle',
			'cycle',
		])
		const r = await zigdoc(['show', 'dep_pkg.cycles.CycA'], APP)
		expect(r.stdout).toContain('alias chain loops')
		expect(r.stdout).toContain('const CycB = CycA;')
	}, 20_000)

	test('mutually recursive type functions and the module index terminate', async () => {
		const { results } = await showJson('dep_pkg.cycles.(CycInst, CycCall)')
		expect(results.map((r) => r.result.status)).toEqual(['found', 'found'])
		const s = await zigdoc(['search', 'Cyc'], APP)
		expect(s.exitCode, s.stderr).toBe(0)
		expect(s.stdout).toContain('dep_pkg.cycles.CycA')
	}, 20_000)
})

describe('11 · UTF-8 truncation', () => {
	test('index doc lines end on a code point boundary', async () => {
		const r = await zigdoc(['search', 'unicodeDoc', '--format', 'json'], APP)
		expect(r.exitCode, r.stderr).toBe(0)
		const out = JSON.parse(r.stdout) as { hits: { doc: string }[] }
		const doc = out.hits[0]!.doc
		expect(doc.length).toBeGreaterThan(0)
		expect(doc).not.toContain('�')
		expect(/^字+$/.test(doc)).toBe(true)
	})
})
