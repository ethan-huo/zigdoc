import type {
	Category,
	ContainerInfo,
	DeclInfo,
	FieldInfo,
	Hop,
	ShowResult,
	Variant,
} from './doc-types.ts'
import type { Hit } from './search.ts'

import { formatSegments } from './query-syntax.ts'

export type RenderContext = {
	zigVersion: string
	/** Absolute path for a virtual path. */
	path: (vpath: string) => string
	/** Show complete docs and every member, including deprecated ones. */
	full: boolean
}

const TYPE_CATS = new Set<Category>([
	'namespace',
	'container',
	'type_function',
	'type',
	'type_type',
	'error_set',
])

const TYPE_VIEW_DOC_LINES = 12
const MEMBER_DOC_CHARS = 110
const EXAMPLE_MAX_LINES = 24

// ---------------------------------------------------------------- doc text

/** Periods that do not end a sentence: `i.e.`, `e.g.`, `etc.`, `vs.`. */
const ABBREVIATION = /\b(?:i\.e|e\.g|etc|vs|cf)\.$/i

/** First sentence of the first paragraph, on one line; never split inside `code`. */
export function firstSentence(doc: string | undefined): string {
	if (!doc) return ''
	const para = (doc.split(/\n\s*\n/)[0] ?? '').replace(/\s*\n\s*/g, ' ').trim()
	let end = para.length
	let inCode = false
	for (let i = 0; i < para.length; i++) {
		const ch = para[i]
		if (ch === '`') inCode = !inCode
		else if (
			!inCode &&
			(ch === '.' || ch === '!' || ch === '?') &&
			(i + 1 === para.length || para[i + 1] === ' ') &&
			!ABBREVIATION.test(para.slice(0, i + 1))
		) {
			end = i + 1
			break
		}
	}
	let s = para.slice(0, end)
	if (s.length > MEMBER_DOC_CHARS)
		s = `${cut(s, MEMBER_DOC_CHARS - 1).trimEnd()}…`
	return s
}

/** The first `max` UTF-16 units of `s`, never splitting a surrogate pair. */
function cut(s: string, max: number): string {
	if (s.length <= max) return s
	const last = s.charCodeAt(max - 1)
	return s.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)
}

function isDeprecated(doc: string | undefined): boolean {
	return !!doc && /^\s*deprecated\b/i.test(doc)
}

function isInternal(doc: string | undefined): boolean {
	return (
		!!doc && /not (intended|meant) to be called|for internal use/i.test(doc)
	)
}

/** "Deprecated; use `X`." → "X" */
function replacement(doc: string | undefined): string | undefined {
	if (!doc) return undefined
	return /\buse\s+`([^`]+)`/i.exec(doc)?.[1]
}

function clipDoc(doc: string, full: boolean): string {
	const lines = doc.split('\n')
	if (full || lines.length <= TYPE_VIEW_DOC_LINES) return doc
	let kept = lines.slice(0, TYPE_VIEW_DOC_LINES).join('\n').trimEnd()
	// Do not leave a fenced block open where the clip falls inside it.
	if ((kept.match(/^```/gm) ?? []).length % 2 === 1) kept += '\n```'
	return `${kept}\n… (${lines.length - TYPE_VIEW_DOC_LINES} more doc lines; full doc: add --full)`
}

function dedent(text: string): string {
	const lines = text.split('\n')
	const indents = lines
		.slice(1)
		.filter((l) => l.trim().length > 0)
		.map((l) => /^ */.exec(l)![0].length)
	const cut = indents.length > 0 ? Math.min(...indents) : 0
	return [
		lines[0]!,
		...lines
			.slice(1)
			.map((l) => l.slice(Math.min(cut, /^ */.exec(l)![0].length))),
	].join('\n')
}

// ---------------------------------------------------------------- signatures

/** Splits `fn name(params) Ret` into its return type; '' when not a fn. */
function returnType(sig: string): string {
	const open = sig.indexOf('(')
	if (!sig.startsWith('fn ') || open < 0) return ''
	let depth = 0
	for (let i = open; i < sig.length; i++) {
		const c = sig[i]
		if (c === '(') depth++
		else if (c === ')' && --depth === 0) return sig.slice(i + 1).trim()
	}
	return ''
}

/** Parameter names of a type function: `fn SentinelSlice(comptime s: T) type` → "s". */
function paramNames(sig: string): string {
	const open = sig.indexOf('(')
	const close = sig.lastIndexOf(')')
	if (open < 0 || close < open) return ''
	return sig
		.slice(open + 1, close)
		.split(',')
		.map(
			(p) =>
				/^(?:comptime\s+|noalias\s+)?([A-Za-z_][\w]*)\s*:/.exec(p.trim())?.[1],
		)
		.filter(Boolean)
		.join(', ')
}

/** Member sig without a value that only restates the type (`.{ ... }` initializers). */
function memberSig(m: DeclInfo): string {
	if (m.cat === 'alias' && m.alias_cat === 'function' && m.alias_sig)
		return m.alias_sig.replace(/^fn\s+[A-Za-z_@"][\w"]*/, `fn ${m.name}`)
	let sig = m.sig.replace(/^(?:const|var)\s+/, (kw) =>
		kw.startsWith('var') ? 'var ' : '',
	)
	const typed = /^([A-Za-z_][\w]*): /.test(sig)
	if (typed) sig = sig.replace(/ = \.\{.*$/, '')
	return sig
}

function effectiveCat(m: DeclInfo): Category {
	return m.cat === 'alias' ? (m.alias_cat ?? 'alias') : m.cat
}

function effectiveDoc(m: DeclInfo): string | undefined {
	return m.doc ?? m.alias_doc
}

// ---------------------------------------------------------------- views

function header(
	title: string,
	ctx: RenderContext,
	vpath?: string,
	line?: number,
): string {
	const loc = vpath ? ` · ${ctx.path(vpath)}${line ? `:${line}` : ''}` : ''
	return `${title} · zig ${ctx.zigVersion}${loc}`
}

function comment(text: string): string {
	return text ? `  // ${text}` : ''
}

function hopLine(h: Hop): string {
	if (h.how === 'alias')
		return `${h.sig || `const ${h.decl.name} = ${h.text}`};${comment(h.decl.fqn)}`
	const body = h.text || 'struct {...}'
	return `${h.sig} { return ${body}; }${comment(h.decl.fqn)}`
}

type Groups = {
	consts: DeclInfo[]
	lifecycle: DeclInfo[]
	methods: DeclInfo[]
	functions: DeclInfo[]
	types: DeclInfo[]
	deprecated: DeclInfo[]
	internal: DeclInfo[]
}

function isSelfType(ret: string, owner: string): boolean {
	const t = ret.replace(/^.*!/, '').trim()
	return t === 'Self' || t === '@This()' || (owner.length > 0 && t === owner)
}

function groupMembers(
	members: DeclInfo[],
	owner: string,
	full: boolean,
): Groups {
	const g: Groups = {
		consts: [],
		lifecycle: [],
		methods: [],
		functions: [],
		types: [],
		deprecated: [],
		internal: [],
	}
	for (const m of members) {
		const doc = effectiveDoc(m)
		if (!full && isDeprecated(doc)) {
			g.deprecated.push(m)
			continue
		}
		if (!full && isInternal(doc)) {
			g.internal.push(m)
			continue
		}
		const cat = effectiveCat(m)
		if (TYPE_CATS.has(cat)) g.types.push(m)
		else if (cat === 'function') {
			const sig = memberSig(m)
			const ret = returnType(sig)
			if (m.self && /^(deinit|toOwned)/.test(m.name)) g.lifecycle.push(m)
			else if (!m.self && (/^init/.test(m.name) || isSelfType(ret, owner)))
				g.lifecycle.push(m)
			else if (m.self) g.methods.push(m)
			else g.functions.push(m)
		} else g.consts.push(m)
	}
	return g
}

const FIELD_TYPE_CHARS = 120

function clip(text: string, max: number): string {
	return text.length > max ? `${cut(text, max - 1)}…` : text
}

function fieldLine(f: FieldInfo): string {
	if (!f.name)
		return `${clip(f.type ?? '?', FIELD_TYPE_CHARS)}${comment(firstSentence(f.doc))}`
	const type = f.type ? `: ${clip(f.type, FIELD_TYPE_CHARS)}` : ''
	const def = f.default ? ` = ${f.default}` : ''
	return `${f.name}${type}${def}${comment(firstSentence(f.doc))}`
}

function wrapList(label: string, items: string[]): string[] {
	const lines: string[] = []
	let cur = `${label}:`
	for (const [i, item] of items.entries()) {
		const piece = `${i === 0 ? ' ' : ', '}${item}`
		if (cur.length + piece.length > 100 && i > 0) {
			lines.push(`${cur},`)
			cur = `  ${item}`
		} else cur += piece
	}
	lines.push(cur)
	return lines
}

function shortestExample(
	members: DeclInfo[],
): { name: string; text: string } | undefined {
	let best: { name: string; text: string } | undefined
	for (const m of members) {
		if (!m.doctest || isDeprecated(m.doc)) continue
		const lines = m.doctest.split('\n').length
		if (lines > EXAMPLE_MAX_LINES) continue
		if (!best || lines < best.text.split('\n').length)
			best = { name: m.name, text: m.doctest }
	}
	return best
}

function containerBody(
	c: ContainerInfo,
	owner: string,
	ctx: RenderContext,
	query: string,
): string[] {
	const out: string[] = []
	const g = groupMembers(c.members, owner, ctx.full)
	if (c.fields.length > 0) {
		if (c.kind === 'enum' && c.fields.every((f) => !f.doc && !f.type)) {
			out.push(
				...wrapList(
					'values',
					c.fields.map((f) => f.name ?? '?'),
				),
			)
		} else {
			out.push(c.kind === 'enum' ? 'values:' : 'fields:')
			for (const f of c.fields) out.push(`  ${fieldLine(f)}`)
		}
	}
	const section = (label: string, list: DeclInfo[]) => {
		if (list.length === 0) return
		out.push(`${label}:`)
		// Variants (`append`, `appendAssumeCapacity`, ...) often share a first
		// sentence; say it once.
		let prev = ''
		for (const m of list) {
			const doc = firstSentence(effectiveDoc(m))
			out.push(`  ${memberSig(m)}${doc === prev ? '' : comment(doc)}`)
			prev = doc
		}
	}
	section('consts', g.consts)
	section('init / deinit', g.lifecycle)
	section(`methods (${g.methods.length})`, g.methods)
	section(`functions (${g.functions.length})`, g.functions)
	if (g.types.length > 0)
		out.push(
			...wrapList(
				'types',
				g.types.map((m) =>
					effectiveCat(m) === 'type_function' && m.cat !== 'alias'
						? `${m.name}(${paramNames(m.sig)})`
						: m.name,
				),
			),
		)
	if (g.deprecated.length > 0)
		out.push(
			...wrapList(
				'deprecated',
				g.deprecated.map((m) => {
					const r = replacement(effectiveDoc(m))
					return r ? `${m.name} → ${r}` : m.name
				}),
			),
		)
	if (g.internal.length > 0)
		out.push(
			...wrapList(
				'internal',
				g.internal.map((m) => m.name),
			),
		)
	const example = shortestExample(c.members)
	if (example)
		out.push(`example (test ${example.name}):`, indent(dedent(example.text)))
	if (g.methods.length + g.lifecycle.length + g.functions.length > 0)
		out.push(`next: zigdoc show '${query}.(<member>, ...)' for full docs`)
	return out
}

function indent(text: string): string {
	return text
		.split('\n')
		.map((l) => (l.length > 0 ? `  ${l}` : l))
		.join('\n')
}

function renderFound(
	query: string,
	r: Extract<ShowResult, { status: 'found' }>,
	ctx: RenderContext,
): string {
	const out: string[] = []
	const target = r.target ?? r.decl
	const c = r.container
	if (c) {
		out.push(header(query, ctx, c.file, c.line))
		const declSig = r.decl.sig
		const firstHopIsDecl = r.hops[0]?.decl.fqn === r.decl.fqn
		if (declSig && !firstHopIsDecl)
			out.push(r.decl.cat === 'alias' ? `${declSig};` : declSig)
		for (const h of r.hops) out.push(hopLine(h))
		const doc = r.decl.doc ?? target.doc
		if (doc) out.push('', clipDoc(doc, ctx.full))
		const owner = (r.hops.at(-1)?.decl.name ?? target.name) || target.name
		const body = containerBody(c, owner, ctx, query)
		if (body.length > 0) out.push('', ...body)
		return out.join('\n')
	}
	if (r.variants) {
		out.push(header(query, ctx, target.file, target.line))
		out.push(target.sig || target.name)
		if (target.doc) out.push('', clipDoc(target.doc, ctx.full))
		out.push('', ...variantLines(target, r.variants, ctx))
		return out.join('\n')
	}
	// A function, constant or variable.
	out.push(header(query, ctx, target.file, target.line))
	if (r.decl.cat === 'alias') {
		out.push(`${r.decl.sig};`)
		if (r.decl.doc) out.push(`/// ${r.decl.doc.replace(/\n/g, '\n/// ')}`)
	}
	out.push(target.sig || target.name)
	if (r.parent && r.parent.name) out.push(`  // in ${r.parent.fqn}`)
	if (target.doc) out.push('', target.doc)
	if (target.doctest)
		out.push(
			'',
			`example (test ${target.name}):`,
			indent(dedent(target.doctest)),
		)
	return out.join('\n')
}

function editDistance(a: string, b: string): number {
	const dp = Array.from({ length: b.length + 1 }, (_, i) => i)
	for (let i = 1; i <= a.length; i++) {
		let prev = dp[0]!
		dp[0] = i
		for (let j = 1; j <= b.length; j++) {
			const tmp = dp[j]!
			dp[j] = Math.min(
				dp[j]! + 1,
				dp[j - 1]! + 1,
				prev + (a[i - 1] === b[j - 1] ? 0 : 1),
			)
			prev = tmp
		}
	}
	return dp[b.length]!
}

/** Names close to `want`: case-insensitive edit distance, then substring. */
export function nearNames(want: string, names: string[], limit = 6): string[] {
	const w = want.toLowerCase()
	return names
		.map((n) => {
			const l = n.toLowerCase()
			let d = editDistance(w, l)
			if (l.includes(w) || w.includes(l)) d = Math.min(d, 1)
			return { n, d }
		})
		.filter((x) => x.d <= Math.max(2, Math.floor(want.length / 3)))
		.sort((a, b) => a.d - b.d)
		.slice(0, limit)
		.map((x) => x.n)
}

/** Symbols elsewhere that a failed lookup may have meant. */
export type Leads = { label: string; hits: Hit[] }

export function leadLines(leads: Leads): string[] {
	if (leads.hits.length === 0) return []
	return [
		`${leads.label}:`,
		...leads.hits.map((h) => `  ${h.fqn}${h.sig ? `  ${h.sig}` : ''}`),
	]
}

function variantLines(
	owner: DeclInfo,
	variants: Variant[],
	ctx: RenderContext,
): string[] {
	const n = variants.length
	const isFn = effectiveCat(owner) === 'type_function'
	const out = [
		isFn
			? `${owner.name} returns one of ${n} containers depending on its arguments:`
			: `${owner.name} is one of ${n} containers; which one depends on comptime arguments zigdoc does not evaluate:`,
	]
	for (const v of variants) {
		const members =
			v.members.length > 0 ? v.members.join(', ') : 'no public members'
		out.push(
			`  ${v.kind} · ${ctx.path(v.file)}:${v.line} · ${clip(members, 90)}`,
		)
		if (v.text) out.push(`    return ${clip(v.text, 96)};`)
	}
	out.push(
		isFn
			? `members depend on the call; query an instantiation in your code or read the branches above`
			: `read the branches above to see which one applies`,
	)
	return out
}

function renderAmbiguous(
	segments: string[],
	r: Extract<ShowResult, { status: 'ambiguous' }>,
	ctx: RenderContext,
): string {
	const query = formatSegments(segments)
	const resolved = formatSegments(segments.slice(0, r.at))
	const out = [
		`ambiguous: ${query} · zig ${ctx.zigVersion}`,
		`resolved up to: ${resolved} (${ctx.path(r.prefix.file)}:${r.prefix.line})`,
		r.prefix.sig || r.prefix.name,
		'',
		...variantLines(r.prefix, r.variants, ctx),
	]
	return out.join('\n')
}

function renderCycle(
	segments: string[],
	r: Extract<ShowResult, { status: 'cycle' }>,
	ctx: RenderContext,
): string {
	const out = [
		`cannot resolve: ${formatSegments(segments)} · zig ${ctx.zigVersion}`,
		`alias chain loops or exceeds the hop limit at ${r.decl.fqn} (${ctx.path(r.decl.file)}:${r.decl.line}):`,
		...r.chain.map((sig) => `  ${sig};`),
	]
	return out.join('\n')
}

function renderUnavailable(
	segments: string[],
	r: Extract<ShowResult, { status: 'unavailable' }>,
	ctx: RenderContext,
): string {
	const why = {
		generated: 'its source is produced by a build step; run `zig build` first',
		unresolved: 'zigdoc cannot place its root source file',
		missing_file:
			'its root source file does not exist (yet); run `zig build` if a step writes it',
	}[r.reason]
	return [
		`not readable: ${formatSegments(segments)} · zig ${ctx.zigVersion}`,
		`module \`${r.module}\` is in the build graph, but ${why}`,
		`source: ${r.source}`,
	].join('\n')
}

export function renderMissing(
	segments: string[],
	r: Extract<ShowResult, { status: 'missing' }>,
	ctx: RenderContext,
	leads: Leads,
): string {
	const query = formatSegments(segments)
	const parts = segments
	const resolved = formatSegments(parts.slice(0, r.at))
	const missing = parts[r.at] ?? ''
	const out = [`not found: ${query} · zig ${ctx.zigVersion}`]
	const where = `${ctx.path(r.prefix.file)}`
	out.push(
		r.not_container
			? `resolved up to: ${resolved} (${where}:${r.prefix.line}) — a ${r.prefix.cat}, not a type with members`
			: `resolved up to: ${resolved} (${where}) — no member \`${missing}\``,
	)
	out.push(...leadLines(leads))
	const names = [...(r.fields ?? []), ...(r.members ?? [])]
	if (names.length > 0) {
		const near = nearNames(missing, names)
		if (near.length > 0)
			out.push(
				`did you mean: ${near.map((n) => `${resolved}.${n}`).join(', ')}`,
			)
		else if (names.length <= 30)
			out.push(...wrapList(`members of ${resolved}`, names))
		else
			out.push(
				`members of ${resolved}: ${names.length} (zigdoc show ${resolved})`,
			)
	}
	return out.join('\n')
}

export function renderShow(
	segments: string[],
	r: ShowResult,
	ctx: RenderContext,
): string {
	const query = formatSegments(segments)
	switch (r.status) {
		case 'found':
			return renderFound(query, r, ctx)
		case 'field': {
			const out = [header(query, ctx, r.owner.file, r.field.line)]
			out.push(
				`${fieldLine({ ...r.field, doc: undefined })}  // field of ${r.owner.fqn}`,
			)
			if (r.field.doc) out.push('', r.field.doc)
			return out.join('\n')
		}
		case 'bad_query':
			return `bad query: ${JSON.stringify(query)}`
		case 'ambiguous':
			return renderAmbiguous(segments, r, ctx)
		case 'cycle':
			return renderCycle(segments, r, ctx)
		case 'unavailable':
			return renderUnavailable(segments, r, ctx)
		case 'no_module':
		case 'missing':
			throw new Error('rendered by the caller with suggestions')
	}
}

export function renderSearch(
	term: string,
	hits: Hit[],
	total: number,
	ctx: RenderContext,
	projectError?: string,
	near: Hit[] = [],
): string {
	const out = [
		`search ${JSON.stringify(term)} · zig ${ctx.zigVersion} · ${hits.length} of ${total}`,
	]
	if (projectError)
		out.push(
			`warning: std only — the build project could not be indexed: ${firstLine(projectError)}`,
		)
	for (const h of hits) out.push(`${h.fqn}${h.sig ? `  ${h.sig}` : ''}`)
	if (hits.length === 0)
		out.push(
			projectError
				? 'no matches in std'
				: 'no matches (search covers std and, inside a build project, its modules)',
		)
	if (near.length > 0) {
		out.push('related names:')
		for (const h of near) out.push(`  ${h.fqn}${h.sig ? `  ${h.sig}` : ''}`)
	}
	return out.join('\n')
}

function firstLine(text: string): string {
	return clip(text.split('\n')[0] ?? '', 160)
}
