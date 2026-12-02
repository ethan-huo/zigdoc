import { describe, expect, test } from 'bun:test'

import { expandQuery, parsePath, QuerySyntaxError } from './query-syntax.ts'

const texts = (input: string) => expandQuery(input).map((q) => q.text)

describe('expandQuery', () => {
	test('plain path', () => {
		expect(expandQuery('std.ArrayList')).toEqual([
			{ text: 'std.ArrayList', segments: ['std', 'ArrayList'] },
		])
	})

	test('group and nested group', () => {
		expect(
			texts(
				'std.multi_array_list.MultiArrayList.(insertBounded, appendAssumeCapacity, Slice.(get, set))',
			),
		).toEqual([
			'std.multi_array_list.MultiArrayList.insertBounded',
			'std.multi_array_list.MultiArrayList.appendAssumeCapacity',
			'std.multi_array_list.MultiArrayList.Slice.get',
			'std.multi_array_list.MultiArrayList.Slice.set',
		])
	})

	test('top-level comma list and whitespace', () => {
		expect(texts(' std.mem.eql ,std.mem.(indexOf,  startsWith) ')).toEqual([
			'std.mem.eql',
			'std.mem.indexOf',
			'std.mem.startsWith',
		])
	})

	test('third-party module path', () => {
		expect(texts('vaxis.Window.(print, clear)')).toEqual([
			'vaxis.Window.print',
			'vaxis.Window.clear',
		])
	})

	test('quoted identifiers keep their dots in one segment', () => {
		expect(expandQuery('dep.Quoted.@"one.two"')[0]!.segments).toEqual([
			'dep',
			'Quoted',
			'@"one.two"',
		])
		expect(texts('dep.Quoted.(@"one.two", @"a)b")')).toEqual([
			'dep.Quoted.@"one.two"',
			'dep.Quoted.@"a)b"',
		])
	})

	test('segments are spelled as Zig source spells the name', () => {
		// Keywords need quoting; plain names never do.
		expect(expandQuery('std.builtin.Type.struct')[0]!.segments.at(-1)).toBe(
			'@"struct"',
		)
		expect(expandQuery('std.@"mem".eql')[0]!.segments).toEqual([
			'std',
			'mem',
			'eql',
		])
		expect(parsePath('a.@"x\\"y"')).toEqual(['a', '@"x\\"y"'])
	})

	for (const bad of [
		'',
		'std.(a',
		'std.a)',
		'std(a)',
		'std..a',
		'std..(a, b)',
		'std.a.',
		'.std',
		'std.(a,)',
		'std.a b',
		'std.@"unterminated',
		'std.@""',
		'(a, b)',
	])
		test(`rejects ${JSON.stringify(bad)}`, () => {
			expect(() => expandQuery(bad)).toThrow(QuerySyntaxError)
		})
})
