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

function scoreTerm(row: IndexRow, term: string): number {
	const [fqn, , , , , doc] = row
	const name = lastSegment(fqn)
	const t = term.toLowerCase()
	if (term.includes('.')) {
		if (fqn === term) return 120
		if (fqn.endsWith(`.${term}`)) return 100
		return fqn.toLowerCase().includes(t) ? 40 : 0
	}
	if (name === term) return 100
	const lname = name.toLowerCase()
	if (lname === t) return 85
	if (lname.startsWith(t)) return 60
	if (lname.includes(t)) return 45
	if (fqn.toLowerCase().includes(t)) return 20
	if (doc.toLowerCase().includes(t)) return 5
	return 0
}

function isDeprecatedRow(row: IndexRow): boolean {
	return /^\s*deprecated\b/i.test(row[5])
}

/** Ranks public symbols by name, then path, then doc text. Every term must match. */
export function search(
	indexes: SymbolIndex[],
	query: string,
	limit: number,
): { hits: Hit[]; total: number } {
	const terms = query.split(/\s+/).filter(Boolean)
	const scored: { index: SymbolIndex; row: IndexRow; score: number }[] = []
	for (const index of indexes) {
		for (const row of index.decls) {
			let score = 0
			let all = true
			for (const term of terms) {
				const s = scoreTerm(row, term)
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
	scored.sort(
		(a, b) =>
			b.score - a.score ||
			segments(a.row[0]) - segments(b.row[0]) ||
			a.row[0].length - b.row[0].length ||
			(a.row[0] < b.row[0] ? -1 : a.row[0] > b.row[0] ? 1 : 0),
	)
	return {
		total: scored.length,
		hits: scored.slice(0, limit).map(({ index, row }) => hit(index, row)),
	}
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
