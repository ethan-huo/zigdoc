#!/usr/bin/env bun

import { c, cli, domainError, group } from '@celados/argc'
import { toStandardJsonSchema } from '@valibot/to-json-schema'
import * as v from 'valibot'

import type { ShowResult } from './doc-types.ts'

import packageJson from '../package.json' with { type: 'json' }
import { initProject, installSkills } from './init.ts'
import { expandQuery, QuerySyntaxError } from './query-syntax.ts'
import {
	leadLines,
	renderMissing,
	renderSearch,
	renderShow,
	type Leads,
	type RenderContext,
} from './render.ts'
import { isNoisy, sameName, search } from './search.ts'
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
				'Find public symbols by name, path or doc text when the exact path is unknown',
		})
		.input(
			s(
				v.object({
					term: v.pipe(
						v.string(),
						v.minLength(1),
						v.description(
							'Words that must all match; a dotted term matches a path suffix',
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
						'Install the zig and zigdoc skills into .agents/skills of the cwd, replacing older copies',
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

function lastSegment(path: string): string {
	return path.slice(path.lastIndexOf('.') + 1)
}

async function explainMissing(
	session: Session,
	query: string,
	r: Extract<ShowResult, { status: 'missing' | 'no_module' }>,
	ctx: RenderContext,
): Promise<string> {
	const indexes = await session.allIndexes()
	const parts = query.split('.')
	let leads: Leads = {
		label: 'same name elsewhere',
		hits: sameName(indexes, lastSegment(query), query),
	}
	const failing = r.status === 'missing' ? parts[r.at] : undefined
	if (leads.hits.length === 0 && failing && failing !== parts.at(-1))
		leads.hits = sameName(indexes, failing, query)
	// Renamed or reshaped APIs (`Futex` → `futexWait`) share no exact name;
	// fall back to a name search for the last segment.
	if (leads.hits.every((h) => isNoisy(h.fqn)))
		leads = {
			label: 'related names',
			hits: search(indexes, lastSegment(query), 5).hits,
		}
	if (r.status === 'missing') return renderMissing(query, r, ctx, leads)
	const names = await session.moduleNames()
	const out = [`not found: ${query} · zig ${ctx.zigVersion}`]
	const graph = await session.project()
	out.push(
		graph
			? `no module \`${r.module}\` — modules here: ${names.join(', ')}`
			: `no module \`${r.module}\` — no build.zig above ${session.cwd}, so only std is available`,
	)
	out.push(...leadLines(leads))
	return out.join('\n')
}

await app.run({
	handlers: {
		show: async ({ input, out }) => {
			let queries: string[]
			try {
				queries = expandQuery(input.query)
			} catch (err) {
				if (err instanceof QuerySyntaxError)
					throw domainError('bad_query', err.message, {
						query: input.query,
						at: err.at,
					})
				throw err
			}
			const session = new Session(process.cwd())
			const ctx = renderContext(session, input.full)
			const results: { query: string; result: ShowResult }[] = []
			for (const query of queries)
				results.push({ query, result: await session.show(query) })
			if (
				results.some(
					(r) =>
						r.result.status === 'missing' || r.result.status === 'no_module',
				)
			)
				process.exitCode = 1
			if (input.format === 'json') return out.json(results)
			const blocks: string[] = []
			for (const { query, result } of results) {
				blocks.push(
					result.status === 'missing' || result.status === 'no_module'
						? await explainMissing(session, query, result, ctx)
						: renderShow(query, result, ctx),
				)
			}
			return `${blocks.join('\n\n')}\n`
		},
		search: async ({ input, out }) => {
			const session = new Session(process.cwd())
			const { hits, total } = search(
				await session.allIndexes(),
				input.term,
				input.limit,
			)
			if (input.format === 'json') return out.json({ total, hits })
			return `${renderSearch(input.term, hits, total, renderContext(session, false))}\n`
		},
		modules: async () => {
			const session = new Session(process.cwd())
			const graph = await session.project()
			if (!graph)
				return {
					build_root: null,
					modules: { std: session.diskPath('std/std.zig') },
				}
			return {
				build_root: graph.buildRoot,
				modules: {
					std: session.diskPath('std/std.zig'),
					...Object.fromEntries(
						[...graph.modules].filter(([n]) => n !== 'std'),
					),
				},
			}
		},
		init: ({ input }) => {
			const session = new Session(process.cwd())
			return initProject(session.zig, process.cwd(), input.name)
		},
		skill: { install: () => installSkills(process.cwd()) },
	},
})
