import { pickFiles } from '@celados/argc/skill'
import { join } from 'node:path'

// Build-time macro: the skills `skill.install` and `init` write into a
// project ship inside the bundle, so installing them needs no network and
// always matches this zigdoc's version.
export function embedProjectSkills(): Record<string, string> {
	return pickFiles(join(import.meta.dir, '..', 'skills'), [
		'**/*.md',
		'**/*.yaml',
	])
}
