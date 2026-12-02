import { describe, expect, test } from 'bun:test'

import { packageName } from './init.ts'
import { firstSentence, nearNames } from './render.ts'

describe('firstSentence', () => {
	test('stops at the first sentence of the first paragraph', () => {
		expect(
			firstSentence('Extend the list. Allocates more.\n\nMore text.'),
		).toBe('Extend the list.')
	})

	test('does not split inside code spans', () => {
		expect(
			firstSentence('Moves `list[index .. list.len]` up. Then inserts.'),
		).toBe('Moves `list[index .. list.len]` up.')
	})

	test('does not stop at abbreviations', () => {
		expect(
			firstSentence('A clock that measures real (i.e. wall-clock) time. More.'),
		).toBe('A clock that measures real (i.e. wall-clock) time.')
	})

	test('joins wrapped lines', () => {
		expect(
			firstSentence(
				'How many T values this list can hold\nwithout allocating.',
			),
		).toBe('How many T values this list can hold without allocating.')
	})
})

describe('nearNames', () => {
	test('ranks close spellings first', () => {
		expect(nearNames('apend', ['append', 'appendSlice', 'pop'])[0]).toBe(
			'append',
		)
	})

	test('drops unrelated names', () => {
		expect(nearNames('File', ['path', 'max_path_bytes'])).toEqual([])
	})
})

test('packageName makes a Zig identifier', () => {
	expect(packageName('my-app')).toBe('my_app')
	expect(packageName('2048')).toBe('_2048')
})

describe('UTF-8 truncation', () => {
	test('a clipped first sentence never ends in half a surrogate pair', () => {
		const s = firstSentence('😀'.repeat(80))
		expect(s.endsWith('…')).toBe(true)
		const body = s.slice(0, -1)
		const last = body.charCodeAt(body.length - 1)
		expect(last >= 0xd800 && last <= 0xdbff).toBe(false)
	})
})
