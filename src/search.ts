import type { IndexRow, SymbolIndex } from './doc-types.ts'

export type Hit = {
	fqn: string
	sig: string
	doc: string
	/** Declaring file (`std/...` for std) and line. */
	file: string
	line: number
}

function hit(index: SymbolIndex, row: IndexRow): Hit {
	return {
		fqn: row[0],
		sig: row[4],
		doc: row[5],
		file: index.files[row[2]] ?? '',
		line: row[3],
	}
}

/**
 * Platform and generated namespaces that match almost any OS-flavored term
 * (`stdout`, `open`, `write`) but are rarely what code should call.
 */
const NOISY =
	/^std\.(os\.(linux|windows|uefi|wasi|plan9|emscripten|freebsd)|c\.|zig\.llvm|Target\.(x86|arm|aarch64|riscv|mips|powerpc|sparc|wasm|nvptx|amdgcn|avr|bpf|csky|hexagon|lanai|loongarch|m68k|msp430|s390x|spirv|ve|xtensa|propeller|kalimba|arc))/

/** True when a symbol lives in a platform/generated namespace. */
export function isNoisy(fqn: string): boolean {
	return NOISY.test(fqn)
}

function lastSegment(fqn: string): string {
	return fqn.slice(fqn.lastIndexOf('.') + 1)
}

function segments(fqn: string): number {
	let n = 1
	for (const c of fqn) if (c === '.') n++
	return n
}

/**
 * A search query: words that must all match, each a set of alternatives
 * (`kill|terminate`) of which the best-scoring one counts.
 */
type Terms = string[][]

export function parseTerms(query: string): Terms {
	return query
		.split(/\s+/)
		.map((word) => word.split('|').filter(Boolean))
		.filter((alts) => alts.length > 0)
}

function scoreWord(row: IndexRow, word: string): number {
	const [fqn, , , , sig, doc] = row
	const name = lastSegment(fqn)
	const t = word.toLowerCase()
	if (word.includes('.')) {
		if (fqn === word) return 120
		if (fqn.endsWith(`.${word}`)) return 100
		return fqn.toLowerCase().includes(t) ? 40 : 0
	}
	if (name === word) return 100
	const lname = name.toLowerCase()
	if (lname === t) return 85
	if (lname.startsWith(t)) return 60
	if (lname.includes(t)) return 45
	if (fqn.toLowerCase().includes(t)) return 20
	if (sig.toLowerCase().includes(t)) return 10
	if (doc.toLowerCase().includes(t)) return 5
	return 0
}

function scoreTerm(row: IndexRow, alts: string[]): number {
	let best = 0
	for (const word of alts) best = Math.max(best, scoreWord(row, word))
	return best
}

function isDeprecatedRow(row: IndexRow): boolean {
	return /^\s*deprecated\b/i.test(row[5])
}

function byRank(
	a: { row: IndexRow; score: number },
	b: { row: IndexRow; score: number },
): number {
	return (
		b.score - a.score ||
		segments(a.row[0]) - segments(b.row[0]) ||
		a.row[0].length - b.row[0].length ||
		(a.row[0] < b.row[0] ? -1 : a.row[0] > b.row[0] ? 1 : 0) ||
		Number(a.row[4] === '') - Number(b.row[4] === '')
	)
}

type Scored = { index: SymbolIndex; row: IndexRow; score: number }

/**
 * Sorts by rank and keeps one row per path: a file module is indexed both as
 * its file root and as the `@import` decl that names it; the decl wins.
 */
function ranked(scored: Scored[]): Scored[] {
	scored.sort(byRank)
	const seen = new Set<string>()
	return scored.filter(({ row }) => {
		if (seen.has(row[0])) return false
		seen.add(row[0])
		return true
	})
}

/**
 * Ranks public symbols by name, then path, then signature, then doc text.
 * Every term must match; a term matches through its best alternative.
 */
export function search(
	indexes: SymbolIndex[],
	terms: Terms,
	limit: number,
): { hits: Hit[]; total: number } {
	const scored: Scored[] = []
	for (const index of indexes) {
		for (const row of index.decls) {
			let score = 0
			let all = true
			for (const alts of terms) {
				const s = scoreTerm(row, alts)
				if (s === 0) {
					all = false
					break
				}
				score += s
			}
			if (!all) continue
			if (NOISY.test(row[0])) score -= 30
			if (isDeprecatedRow(row)) score -= 25
			scored.push({ index, row, score })
		}
	}
	const unique = ranked(scored)
	return {
		total: unique.length,
		hits: unique.slice(0, limit).map(({ index, row }) => hit(index, row)),
	}
}

/** Lowercase words of an identifier: `collectOutput` → collect, output. */
function words(name: string): string[] {
	return name
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.split(/[^A-Za-z0-9]+/)
		.map((w) => w.toLowerCase())
		.filter((w) => w.length >= 3)
}

function editDistance(a: string, b: string, max: number): number {
	if (Math.abs(a.length - b.length) > max) return max + 1
	let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
	for (let i = 1; i <= a.length; i++) {
		const cur = [i]
		let low = i
		for (let j = 1; j <= b.length; j++) {
			const v = Math.min(
				prev[j]! + 1,
				cur[j - 1]! + 1,
				prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
			)
			cur.push(v)
			low = Math.min(low, v)
		}
		if (low > max) return max + 1
		prev = cur
	}
	return prev[b.length]!
}

/**
 * Names close to a query that matched nothing: misspellings (edit distance)
 * and names sharing its words (`collectOutput` → `std.process.Child.collect`).
 */
export function related(
	indexes: SymbolIndex[],
	terms: Terms,
	limit = 8,
): Hit[] {
	const wanted = terms.flat().map((w) => {
		const leaf = lastSegment(w)
		return { lower: leaf.toLowerCase(), words: words(leaf) }
	})
	const scored: Scored[] = []
	for (const index of indexes)
		for (const row of index.decls) {
			const lname = lastSegment(row[0]).toLowerCase()
			const nameWords = new Set(words(lastSegment(row[0])))
			let score = 0
			for (const w of wanted) {
				const max = w.lower.length >= 8 ? 2 : 1
				if (editDistance(w.lower, lname, max) <= max) score += 100
				for (const part of w.words) if (nameWords.has(part)) score += 30
			}
			if (score === 0) continue
			if (NOISY.test(row[0])) score -= 30
			if (isDeprecatedRow(row)) score -= 25
			scored.push({ index, row, score })
		}
	return ranked(scored)
		.slice(0, limit)
		.map(({ index, row }) => hit(index, row))
}

/** Public symbols named exactly `name` anywhere in the indexes. */
export function sameName(
	indexes: SymbolIndex[],
	name: string,
	exclude: string,
	limit = 8,
): Hit[] {
	const rows: { index: SymbolIndex; row: IndexRow }[] = []
	for (const index of indexes)
		for (const row of index.decls)
			if (lastSegment(row[0]) === name && row[0] !== exclude)
				rows.push({ index, row })
	rows.sort(
		({ row: a }, { row: b }) =>
			Number(NOISY.test(a[0])) - Number(NOISY.test(b[0])) ||
			Number(isDeprecatedRow(a)) - Number(isDeprecatedRow(b)) ||
			segments(a[0]) - segments(b[0]) ||
			(a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
	)
	return rows.slice(0, limit).map(({ index, row }) => hit(index, row))
}
