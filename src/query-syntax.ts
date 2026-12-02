/**
 * Expands grouped symbol queries:
 *   `std.Type.(a, b, Nested.(c, d))` → std.Type.a, std.Type.b, std.Type.Nested.c, std.Type.Nested.d
 * Commas also separate top-level queries: `std.mem.eql, std.mem.indexOf`.
 */
export class QuerySyntaxError extends Error {
	readonly at: number
	constructor(message: string, at: number) {
		super(message)
		this.at = at
	}
}

export function expandQuery(input: string): string[] {
	let pos = 0
	const out: string[] = []

	const skipSpace = () => {
		while (pos < input.length && /\s/.test(input[pos]!)) pos++
	}

	const join = (prefix: string, part: string) =>
		prefix ? `${prefix}.${part}` : part

	const parseItem = (prefix: string) => {
		skipSpace()
		const start = pos
		while (pos < input.length && !'(),'.includes(input[pos]!)) pos++
		let part = input.slice(start, pos).trim()
		if (part.length === 0)
			throw new QuerySyntaxError('expected a symbol', start)
		if (/\s/.test(part))
			throw new QuerySyntaxError(`unexpected space in "${part}"`, start)
		if (input[pos] === '(') {
			if (!part.endsWith('.'))
				throw new QuerySyntaxError(
					`a group needs a trailing dot: "${part}.(...)"`,
					pos,
				)
			part = part.slice(0, -1)
			pos++
			parseList(join(prefix, part), true)
			return
		}
		if (part.startsWith('.') || part.endsWith('.') || part.includes('..'))
			throw new QuerySyntaxError(`malformed symbol "${part}"`, start)
		out.push(join(prefix, part))
	}

	const parseList = (prefix: string, closed: boolean) => {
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

	parseList('', false)
	skipSpace()
	if (pos !== input.length) throw new QuerySyntaxError('trailing input', pos)
	return out
}
