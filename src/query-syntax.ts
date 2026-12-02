/**
 * Symbol query syntax, parsed into path segments:
 *   `std.Type.(a, b, Nested.(c, d))` → std.Type.a, std.Type.b, std.Type.Nested.c, std.Type.Nested.d
 *   `dep.Quoted.@"one.two"`          → dep / Quoted / @"one.two"
 * Commas also separate top-level queries: `std.mem.eql, std.mem.find`.
 *
 * Segments are spelled the way Zig source spells the name (the doc core
 * looks names up by their source token), so a keyword becomes `@"struct"`
 * and an over-quoted plain name `@"foo"` becomes `foo`.
 */
export class QuerySyntaxError extends Error {
	readonly at: number
	constructor(message: string, at: number) {
		super(message)
		this.at = at
	}
}

export type Query = {
	/** Display form: segments joined by dots. */
	text: string
	segments: string[]
}

const KEYWORDS = new Set([
	'addrspace',
	'align',
	'allowzero',
	'and',
	'anyframe',
	'anytype',
	'asm',
	'break',
	'callconv',
	'catch',
	'comptime',
	'const',
	'continue',
	'defer',
	'else',
	'enum',
	'errdefer',
	'error',
	'export',
	'extern',
	'fn',
	'for',
	'if',
	'inline',
	'linksection',
	'noalias',
	'noinline',
	'nosuspend',
	'opaque',
	'or',
	'orelse',
	'packed',
	'pub',
	'resume',
	'return',
	'struct',
	'suspend',
	'switch',
	'test',
	'threadlocal',
	'try',
	'union',
	'unreachable',
	'var',
	'volatile',
	'while',
])

/** Primitive values and types: a decl with one of these names needs `@"..."`. */
const PRIMITIVES = new Set([
	'anyerror',
	'anyopaque',
	'bool',
	'c_char',
	'c_int',
	'c_long',
	'c_longdouble',
	'c_longlong',
	'c_short',
	'c_uint',
	'c_ulong',
	'c_ulonglong',
	'c_ushort',
	'comptime_float',
	'comptime_int',
	'f16',
	'f32',
	'f64',
	'f80',
	'f128',
	'false',
	'isize',
	'noreturn',
	'null',
	'true',
	'type',
	'undefined',
	'usize',
	'void',
])

const PLAIN = /^[A-Za-z_][A-Za-z0-9_]*$/

function isPrimitive(name: string): boolean {
	return PRIMITIVES.has(name) || /^[iu](?:0|[1-9]\d*)$/.test(name)
}

/** Source spelling of a decl name. */
function spell(name: string): string {
	if (PLAIN.test(name) && !KEYWORDS.has(name) && !isPrimitive(name)) return name
	return `@"${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** Display form of a segment list. */
export function formatSegments(segments: string[]): string {
	return segments.join('.')
}

export function expandQuery(input: string): Query[] {
	let pos = 0
	const out: Query[] = []

	const skipSpace = () => {
		while (pos < input.length && /\s/.test(input[pos]!)) pos++
	}

	/** One segment: a plain name or `@"..."`. */
	const parseSegment = (): string => {
		const start = pos
		if (input.startsWith('@"', pos)) {
			pos += 2
			let name = ''
			for (;;) {
				const c = input[pos]
				if (c === undefined)
					throw new QuerySyntaxError('unterminated @"..."', start)
				pos++
				if (c === '"') break
				if (c === '\\') {
					const e = input[pos++]
					if (e === undefined)
						throw new QuerySyntaxError('unterminated @"..."', start)
					if (e === 'x') {
						const hex = input.slice(pos, pos + 2)
						if (!/^[0-9a-fA-F]{2}$/.test(hex))
							throw new QuerySyntaxError('bad \\x escape', pos)
						name += String.fromCharCode(parseInt(hex, 16))
						pos += 2
					} else
						name +=
							({ n: '\n', t: '\t', r: '\r' } as Record<string, string>)[e] ?? e
				} else name += c
			}
			if (name.length === 0) throw new QuerySyntaxError('empty @"" name', start)
			return spell(name)
		}
		while (pos < input.length && /[A-Za-z0-9_]/.test(input[pos]!)) pos++
		const name = input.slice(start, pos)
		if (name.length === 0) {
			const c = input[pos]
			throw new QuerySyntaxError(
				c === '.' ? 'empty segment' : 'expected a symbol',
				start,
			)
		}
		return spell(name)
	}

	const parseItem = (prefix: string[]) => {
		skipSpace()
		const segs = [...prefix]
		for (;;) {
			if (input[pos] === '(') {
				if (segs.length === prefix.length || input[pos - 1] !== '.')
					throw new QuerySyntaxError(
						'a group needs a path and a dot: "Type.(a, b)"',
						pos,
					)
				pos++
				parseList(segs, true)
				return
			}
			segs.push(parseSegment())
			if (input[pos] !== '.') break
			pos++
		}
		const c = input[pos]
		if (c !== undefined && !/[\s,)]/.test(c))
			throw new QuerySyntaxError(`unexpected "${c}"`, pos)
		out.push({ text: formatSegments(segs), segments: segs })
	}

	const parseList = (prefix: string[], closed: boolean) => {
		for (;;) {
			parseItem(prefix)
			skipSpace()
			const c = input[pos]
			if (c === ',') {
				pos++
				continue
			}
			if (c === ')') {
				if (!closed) throw new QuerySyntaxError('unmatched ")"', pos)
				pos++
				return
			}
			if (c === undefined) {
				if (closed) throw new QuerySyntaxError('missing ")"', pos)
				return
			}
			throw new QuerySyntaxError(`unexpected "${c}"`, pos)
		}
	}

	parseList([], false)
	skipSpace()
	if (pos !== input.length) throw new QuerySyntaxError('trailing input', pos)
	return out
}

/** The name a source spelling denotes: `@"my-lib"` → `my-lib`. */
export function unspell(segment: string): string {
	if (!segment.startsWith('@"')) return segment
	return segment.slice(2, -1).replace(/\\(.)/g, '$1')
}

/** Parses one symbol path (an index FQN, for example) into segments. */
export function parsePath(path: string): string[] | undefined {
	try {
		const q = expandQuery(path)
		return q.length === 1 ? q[0]!.segments : undefined
	} catch {
		return undefined
	}
}
