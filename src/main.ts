#!/usr/bin/env bun

import { c, cli, domainError, group } from '@celados/argc'
import { toStandardJsonSchema } from '@valibot/to-json-schema'
import * as v from 'valibot'

import type { ShowResult } from './doc-types.ts'

import packageJson from '../package.json' with { type: 'json' }
import { initProject, installSkills } from './init.ts'
import { describeSource } from './project.ts'
import {
	expandQuery,
	formatSegments,
	type Query,
	QuerySyntaxError,
} from './query-syntax.ts'
import {
	leadLines,
	renderMissing,
	renderSearch,
	renderShow,
	type Leads,
	type RenderContext,
} from './render.ts'
import { isNoisy, parseTerms, related, sameName, search } from './search.ts'
import { Session } from './session.ts'
import { embedSkill } from './skill.embed.ts' with { type: 'macro' }

const s = toStandardJsonSchema

const Format = v.optional(v.picklist(['text', 'json']), 'text')

const schema = {
	show: c
		.meta({
			description:
				'Show docs for Zig symbols from std or from modules of the build.zig project around the cwd',
			examples: [
				'zigdoc show std.ArrayList',
				"zigdoc show 'std.ArrayList.(append, toOwnedSlice, items)'",
				'zigdoc show "{ query: \'std.json\', full: true }"',
			],
		})
		.input(
			s(
				v.object({
					query: v.pipe(
						v.string(),
						v.minLength(1),
						v.description(
							'Dotted path; `Type.(a, b, Nested.(c))` groups members, commas separate queries',
						),
					),
					full: v.optional(
						v.pipe(
							v.boolean(),
							v.description(
								'Whole doc text plus deprecated and internal members',
							),
						),
						false,
					),
					format: Format,
				}),
			),
		)
		.positional('query'),
	search: c
		.meta({
			description:
				'Find public symbols by name, path, signature or doc text when the exact path is unknown',
			examples: [
				'zigdoc search stdout',
				'zigdoc search json stringify',
				"zigdoc search 'process kill|terminate|wait'",
			],
		})
		.input(
			s(
				v.object({
					term: v.pipe(
						v.string(),
						v.minLength(1),
						v.description(
							'Words that must all match; `a|b` matches either word; a dotted word matches a path suffix',
						),
					),
					limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1)), 20),
					format: Format,
				}),
			),
		)
		.positional('term'),
	modules: c
		.meta({
			description:
				'List the modules a query can start with in the build.zig project around the cwd',
		})
		.input(s(v.object({}))),
	init: c
		.meta({
			description:
				'Scaffold a Zig project in the cwd: build.zig, build.zig.zon, src/main.zig, AGENTS.md and .agents/skills',
		})
		.input(
			s(
				v.object({
					name: v.optional(
						v.pipe(
							v.string(),
							v.description('Package name; defaults to the directory name'),
						),
					),
				}),
			),
		),
	skill: group(
		{
			description:
				'Project skills: open when setting up agent guidance in an existing Zig project',
		},
		{
			install: c
				.meta({
					description:
						'Install the zig and zigdoc skills into .agents/skills of the cwd; updates the files it ships and leaves every other file alone',
				})
				.input(s(v.object({}))),
		},
	),
}

const app = cli(schema, {
	name: 'zigdoc',
	version: packageJson.version,
	description:
		'Zig std and dependency docs for agents, read from your local zig install',
	skill: embedSkill(),
})

function renderContext(session: Session, full: boolean): RenderContext {
	return {
		zigVersion: session.zig.version,
		path: (p) => session.diskPath(p),
		full,
	}
}

const FAILED = new Set<ShowResult['status']>([
	'missing',
	'no_module',
	'ambiguous',
	'cycle',
	'unavailable',
])

async function explainMissing(
	session: Session,
	segments: string[],
	r: Extract<ShowResult, { status: 'missing' | 'no_module' }>,
	ctx: RenderContext,
): Promise<string> {
	const query = formatSegments(segments)
	const { indexes, projectError } = await session.allIndexes()
	const last = segments.at(-1) ?? ''
	let leads: Leads = {
		label: 'same name elsewhere',
		hits: await session.roundTrips(sameName(indexes, last, query)),
	}
	const failing = r.status === 'missing' ? segments[r.at] : undefined
	if (leads.hits.length === 0 && failing && failing !== last)
		leads.hits = await session.roundTrips(sameName(indexes, failing, query))
	// Renamed or reshaped APIs (`Futex` → `futexWait`) share no exact name;
	// fall back to a name search for the last segment.
	if (leads.hits.every((h) => isNoisy(h.fqn)))
		leads = {
			label: 'related names',
			hits: await session.roundTrips(search(indexes, [[last]], 5).hits),
		}
	const note = projectError
		? [
				`note: suggestions cover std only; the build project could not be indexed: ${projectError.split('\n')[0]}`,
			]
		: []
	if (r.status === 'missing')
		return [renderMissing(segments, r, ctx, leads), ...note].join('\n')
	const names = await session.moduleNames()
	const out = [`not found: ${query} · zig ${ctx.zigVersion}`]
	const graph = await session.project()
	out.push(
		graph
			? `no module \`${r.module}\` — modules here: ${names.join(', ')}`
			: `no module \`${r.module}\` — no build.zig above ${session.cwd}, so only std is available`,
	)
	out.push(...leadLines(leads), ...note)
	return out.join('\n')
}

function parseQueries(input: string): Query[] {
	try {
		return expandQuery(input)
	} catch (err) {
		if (err instanceof QuerySyntaxError)
			throw domainError('bad_query', err.message, {
				query: input,
				at: err.at,
			})
		throw err
	}
}

await app.run({
	handlers: {
		show: async ({ input, out }) => {
			const queries = parseQueries(input.query)
			const session = new Session(process.cwd())
			const ctx = renderContext(session, input.full)
			const results: { query: string; result: ShowResult }[] = []
			for (const q of queries)
				results.push({ query: q.text, result: await session.show(q.segments) })
			if (results.some((r) => FAILED.has(r.result.status))) process.exitCode = 1
			if (input.format === 'json') return out.json(results)
			const blocks: string[] = []
			for (const [i, { result }] of results.entries()) {
				const segments = queries[i]!.segments
				blocks.push(
					result.status === 'missing' || result.status === 'no_module'
						? await explainMissing(session, segments, result, ctx)
						: renderShow(segments, result, ctx),
				)
			}
			return `${blocks.join('\n\n')}\n`
		},
		search: async ({ input, out }) => {
			const session = new Session(process.cwd())
			const { indexes, projectError } = await session.allIndexes()
			const terms = parseTerms(input.term)
			if (terms.length === 0)
				throw domainError('bad_query', 'no search words', { query: input.term })
			const { hits, total } = search(indexes, terms, input.limit)
			const near = total === 0 ? related(indexes, terms) : []
			if (input.format === 'json')
				return out.json({
					total,
					hits,
					...(total === 0 ? { related: near } : {}),
					...(projectError
						? { project: { indexed: false, error: projectError } }
						: {}),
				})
			return `${renderSearch(input.term, hits, total, renderContext(session, false), projectError, near)}\n`
		},
		modules: async () => {
			const session = new Session(process.cwd())
			const graph = await session.project()
			const std = session.diskPath('std/std.zig')
			if (!graph) return { build_root: null, modules: { std } }
			const modules: Record<string, string> = { std }
			const generated: Record<string, string> = {}
			const conflicts: Record<string, string[]> = {}
			for (const [name, head] of graph.heads) {
				if (name === 'std') continue
				const node = graph.nodes.get(head.module)!
				modules[name] = describeSource(node.source)
				if (node.source.kind === 'options')
					generated[name] = node.source.partial
						? 'b.addOptions; contents known before the build, except file and directory options'
						: 'b.addOptions; contents known before the build'
				else if (node.source.kind === 'generated')
					generated[name] = 'build step output; run `zig build` before querying'
				if (head.shadowed.length > 0)
					conflicts[name] = [head.module, ...head.shadowed].map((id, i) => {
						const n = graph.nodes.get(id)!
						const where = describeSource(n.source)
						return i === 0
							? `${where} (queries use this: ${n.rootPackage ? 'root package' : 'nearest dependency'})`
							: `${where} (${n.rootPackage ? 'root package' : 'dependency'}, imported by name elsewhere)`
					})
			}
			return {
				build_root: graph.buildRoot,
				modules,
				...(Object.keys(generated).length > 0 ? { generated } : {}),
				...(Object.keys(conflicts).length > 0 ? { conflicts } : {}),
			}
		},
		init: ({ input }) => {
			const session = new Session(process.cwd())
			return initProject(session.zig, process.cwd(), input.name)
		},
		skill: { install: () => installSkills(process.cwd()) },
	},
})
