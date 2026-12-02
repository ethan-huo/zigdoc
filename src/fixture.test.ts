import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

import { expectGolden, REPO, zigdoc } from './test-cli.ts'

// test/fixtures/app depends on ../dep_pkg by path; dep_pkg's root module
// imports a second module `sub` that app never names (a transitive module).
const APP = join(REPO, 'test', 'fixtures', 'app')

describe('build.zig modules', () => {
	test('modules lists every reachable module', async () => {
		const r = await zigdoc(['modules'], APP)
		expect(r.exitCode, r.stderr).toBe(0)
		for (const name of ['app:', 'dep_pkg:', 'helper:', 'sub:'])
			expect(r.stdout).toContain(name)
		expect(r.stdout).not.toContain('orphan')
	})

	test('dependency type function through a re-export', async () => {
		const r = await zigdoc(['show', 'dep_pkg.Stack'], APP)
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain('const Stack = sub.Stack;')
		expect(r.stdout).toContain('  items: []T = &.{}')
		expect(r.stdout).toContain('  empty: Self')
		expect(r.stdout).toContain(
			'fn push(self: *Self, gpa: std.mem.Allocator, item: T) !void',
		)
		expectGolden('fixture.dep_pkg.Stack', r.stdout)
	})

	test('member of a dependency type, a transitive module, a relative file', async () => {
		const r = await zigdoc(
			['show', 'dep_pkg.Stack.pop, sub.Answer, dep_pkg.strings.isEmpty'],
			APP,
		)
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain('fn pop(self: *Self) ?T')
		expect(r.stdout).toContain('value: u32 = 42')
		expect(r.stdout).toContain('fn isEmpty(s: []const u8) bool')
		expectGolden('fixture.members', r.stdout)
	})

	// In the fixture rather than std: std deletes its deprecated aliases
	// between releases, which would turn the nightly master run red.
	test('deprecated alias says so and still shows the target', async () => {
		const r = await zigdoc(['show', 'dep_pkg.OldStack'], APP)
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain('const OldStack = sub.Stack;')
		expect(r.stdout).toContain('Deprecated; use `Stack`.')
		expect(r.stdout).toContain('  items: []T = &.{}')
	})

	test('a type view folds deprecated members into one line', async () => {
		const r = await zigdoc(['show', 'dep_pkg'], APP)
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain('deprecated: OldStack → Stack')
	})

	test('missing member lists what the module has', async () => {
		const r = await zigdoc(['show', 'dep_pkg.Stak'], APP)
		expect(r.exitCode).toBe(1)
		expect(r.stdout).toContain('did you mean: dep_pkg.Stack')
	})

	test('search covers project modules', async () => {
		const r = await zigdoc(['search', 'isEmpty'], APP)
		expect(r.exitCode, r.stderr).toBe(0)
		expect(r.stdout).toContain('isEmpty  fn isEmpty(s: []const u8) bool')
	})
})
