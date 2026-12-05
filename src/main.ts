#!/usr/bin/env bun

import { createCli } from '@celados/argc'

import packageJson from '../package.json' with { type: 'json' }
import { router } from './router.ts'
import { embedSkill } from './skill.embed.ts' with { type: 'macro' }

const app = createCli(router, {
	name: 'zigdoc',
	version: packageJson.version,
	description:
		'Zig std and dependency docs for agents, read from your local zig install',
	skill: embedSkill(),
})

const code = await app.run()
process.exit(code || Number(process.exitCode ?? 0))
