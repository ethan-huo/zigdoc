import { describe, expect, test } from 'bun:test'

import type { IndexRow, SymbolIndex } from './doc-types.ts'

import { parseTerms, related, search } from './search.ts'
import { zigdoc } from './test-cli.ts'

const row = (fqn: string, sig = '', doc = '', file = 0, line = 1): IndexRow => [
	fqn,
	'function',
	file,
	line,
	sig,
	doc,
]

const index: SymbolIndex = {
	files: ['std/std.zig', 'std/array_list.zig'],
	decls: [
		row('std.process.Child.kill', 'fn kill(child: *Child, io: Io) void'),
		row(
			'std.process.Child.wait',
			'fn wait(child: *Child, io: Io) WaitError!Term',
		),
		row('std.process.exit', 'fn exit(status: u8) noreturn'),
		row('std.Thread.join', 'fn join(self: Thread) void'),
		row('std.fs.File.close', 'fn close(file: File, io: Io) void'),
		row('std.array_list', 'const array_list = @import("array_list.zig")'),
		row('std.array_list', '', '', 1, 1),
		row('std.ArrayList', 'fn ArrayList(comptime T: type) type'),
		row(
			'std.json.parseFromSlice',
			'fn parseFromSlice(comptime T: type, gpa: Allocator) Parsed(T)',
		),
	],
}

const names = (hits: { fqn: string }[]) => hits.map((h) => h.fqn)

describe('parseTerms', () => {
	test('words are and-ed, `|` separates alternatives', () => {
		expect(parseTerms(' process  kill|terminate ')).toEqual([
			['process'],
			['kill', 'terminate'],
		])
	})
	test('empty alternatives drop out', () => {
		expect(parseTerms('a|| |')).toEqual([['a']])
		expect(parseTerms('|')).toEqual([])
	})
})

describe('search', () => {
	test('a word matches through any of its alternatives', () => {
		const { hits } = search(
			[index],
			parseTerms('process kill|terminate|stop'),
			10,
		)
		expect(names(hits)).toEqual(['std.process.Child.kill'])
	})

	test('alternatives rank by their best match', () => {
		const { hits } = search([index], parseTerms('join|close|wait'), 10)
		expect(names(hits)).toEqual([
			'std.Thread.join',
			'std.fs.File.close',
			'std.process.Child.wait',
		])
	})

	test('signatures match below names and paths', () => {
		const { hits } = search([index], parseTerms('Allocator'), 10)
		expect(names(hits)).toEqual(['std.json.parseFromSlice'])
		const { hits: io } = search([index], parseTerms('io'), 10)
		// `process` contains no "io"; the Io parameter is what matches.
		expect(names(io)).toContain('std.process.Child.kill')
	})

	test('one hit per path', () => {
		const { hits, total } = search([index], parseTerms('array_list'), 10)
		expect(total).toBe(1)
		expect(hits[0]!.sig).toContain('@import')
	})
})

describe('related', () => {
	test('misspellings', () => {
		expect(names(related([index], parseTerms('ArrayLsit'))).at(0)).toBe(
			'std.ArrayList',
		)
	})
	test('names sharing a word of the query', () => {
		expect(names(related([index], parseTerms('killChild')))).toContain(
			'std.process.Child.kill',
		)
	})
	test('nothing close is nothing', () => {
		expect(related([index], parseTerms('zzzzqq'))).toEqual([])
	})
})

describe('search CLI', () => {
	test('no match lists related names; an empty query is rejected', async () => {
		const text = await zigdoc(['search', 'ArrayLsit'])
		expect(text.exitCode, text.stderr).toBe(0)
		expect(text.stdout).toContain(
			'related names:\n  std.ArrayList  fn ArrayList',
		)
		const json = await zigdoc(['search', 'ArrayLsit', '--format', 'json'])
		const out = JSON.parse(json.stdout) as {
			total: number
			related: { fqn: string }[]
		}
		expect(out.total).toBe(0)
		expect(out.related[0]!.fqn).toBe('std.ArrayList')
		const bad = await zigdoc(['search', '|'])
		expect(bad.exitCode).toBe(1)
		expect(bad.stdout + bad.stderr).toContain('bad_query')
	}, 60_000)
})
