import { describe, expect, test } from 'bun:test'

import { expandQuery, QuerySyntaxError } from './query-syntax.ts'

describe('expandQuery', () => {
	test('plain path', () => {
		expect(expandQuery('std.ArrayList')).toEqual(['std.ArrayList'])
	})

	test('group and nested group', () => {
		expect(
			expandQuery(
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
		expect(
			expandQuery(' std.mem.eql ,std.mem.(indexOf,  startsWith) '),
		).toEqual(['std.mem.eql', 'std.mem.indexOf', 'std.mem.startsWith'])
	})

	test('third-party module path', () => {
		expect(expandQuery('vaxis.Window.(print, clear)')).toEqual([
			'vaxis.Window.print',
			'vaxis.Window.clear',
		])
	})

	for (const bad of [
		'',
		'std.(a',
		'std.a)',
		'std(a)',
		'std..a',
		'std.a.',
		'.std',
		'std.(a,)',
		'std.a b',
	])
		test(`rejects ${JSON.stringify(bad)}`, () => {
			expect(() => expandQuery(bad)).toThrow(QuerySyntaxError)
		})
})
