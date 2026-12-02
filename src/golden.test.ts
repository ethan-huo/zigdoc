import { describe, expect, test } from 'bun:test'

import { expectGolden, zigdoc } from './test-cli.ts'

// The agent tasks from docs/design.md ("验收"): each must be answerable from
// the output of one or two queries.

describe('std views', () => {
	test('type function is followed to its struct (fields, consts, methods)', async () => {
		const r = await zigdoc(['show', 'std.ArrayList'])
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain(
			'fn ArrayList(comptime T: type) type { return array_list.Aligned(T, null); }',
		)
		expect(r.stdout).toContain('  items: Slice')
		expect(r.stdout).toContain('  empty: Self')
		expect(r.stdout).toContain(
			'fn append(self: *Self, gpa: Allocator, item: T) Allocator.Error!void',
		)
		expect(r.stdout).toContain('fn deinit(self: *Self, gpa: Allocator) void')
		expect(r.stdout).toContain('fn toOwnedSlice(')
		expect(r.stdout).toMatch(/array_list\.zig:\d+\n/)
		expectGolden('std.ArrayList', r.stdout)
	})

	test('member path goes through the type function', async () => {
		const r = await zigdoc(['show', 'std.ArrayList.append'])
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain(
			'fn append(self: *Self, gpa: Allocator, item: T) Allocator.Error!void',
		)
		expect(r.stdout).toContain('Extend the list by 1 element.')
		expectGolden('std.ArrayList.append', r.stdout)
	})

	test('grouped members and a field', async () => {
		const r = await zigdoc([
			'show',
			'std.ArrayList.(append, toOwnedSlice, items)',
		])
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain('std.ArrayList.toOwnedSlice')
		expect(r.stdout).toContain(
			'items: Slice  // field of std.array_list.Aligned',
		)
		expectGolden('std.ArrayList.group', r.stdout)
	})

	test('moved symbol: not found points at the new location', async () => {
		const r = await zigdoc(['show', 'std.fs.File.stdout'])
		expect(r.exitCode).toBe(1)
		expect(r.stdout).toContain('not found: std.fs.File.stdout')
		expect(r.stdout).toContain('no member `File`')
		expect(r.stdout).toContain('std.Io.File.stdout  fn stdout() File')
		expectGolden('std.fs.File.stdout', r.stdout)
	})

	test('stdout at its current location', async () => {
		const r = await zigdoc(['show', 'std.Io.File.stdout'])
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain('fn stdout() File')
		expectGolden('std.Io.File.stdout', r.stdout)
	})

	test('Allocating writer: construct, write, take the result', async () => {
		const r = await zigdoc(['show', 'std.Io.Writer.Allocating'])
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain('fn init(allocator: Allocator) Allocating')
		expect(r.stdout).toContain('  writer: Writer')
		expect(r.stdout).toContain(
			'fn toOwnedSlice(a: *Allocating) Allocator.Error![]u8',
		)
		expect(r.stdout).toContain('fn written(a: *Allocating) []u8')
		expectGolden('std.Io.Writer.Allocating', r.stdout)
	})

	test('json: serialize a value to a writer', async () => {
		const r = await zigdoc(['show', 'std.json.Stringify'])
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain(
			'fn value(v: anytype, options: Options, writer: *Writer) Error!void',
		)
		expect(r.stdout).toContain(
			'fn write(self: *Stringify, v: anytype) Error!void',
		)
		expect(r.stdout).toContain('example (test valueAlloc):')
		expectGolden('std.json.Stringify', r.stdout)
	})

	test('deprecated alias says so and still shows the target', async () => {
		const r = await zigdoc(['show', 'std.ArrayListUnmanaged'])
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain('const ArrayListUnmanaged = ArrayList;')
		expect(r.stdout).toContain('Deprecated; use `ArrayList`.')
		expect(r.stdout).toContain('  items: Slice')
	})

	test('search by name', async () => {
		const r = await zigdoc(['search', 'stdout'])
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout.split('\n')[1]).toBe('std.Io.File.stdout  fn stdout() File')
		expectGolden('search.stdout', r.stdout)
	})

	test('unknown module outside a project', async () => {
		const r = await zigdoc(['show', 'ArrayList'], '/')
		expect(r.exitCode).toBe(1)
		expect(r.stdout).toContain('no module `ArrayList`')
		expect(r.stdout).toContain('std.ArrayList')
	})

	test('json format carries the raw result', async () => {
		const r = await zigdoc(['show', 'std.Io.File.stdout', '--format', 'json'])
		expect(r.exitCode, r.stderr).toBe(0)
		const parsed = JSON.parse(r.stdout) as { result: { status: string } }[]
		expect(parsed[0]!.result.status).toBe('found')
	})

	test('bad grouped syntax is a domain error', async () => {
		const r = await zigdoc(['show', 'std.(a'])
		expect(r.exitCode).toBe(1)
		expect(r.stderr).toContain('code: bad_query')
	})
})
