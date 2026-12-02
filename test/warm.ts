// Fills the caches the CLI tests share before they run in parallel: the doc
// and cfg cores (compiled by zig on first use), the std symbol index and the
// fixture's build configuration. On a cold CI runner these take tens of
// seconds once; every test after them takes milliseconds.
import { join } from 'node:path'

const repo = join(import.meta.dir, '..')
const entry = join(repo, 'src', 'main.ts')
const steps: [string[], string][] = [
	[['search', 'stdout'], repo],
	[['modules'], join(repo, 'test', 'fixtures', 'app')],
]
for (const [args, cwd] of steps) {
	const proc = Bun.spawnSync(['bun', 'run', entry, ...args], {
		cwd,
		stdout: 'ignore',
		stderr: 'inherit',
	})
	if (proc.exitCode !== 0)
		throw new Error(`warm-up failed: zigdoc ${args.join(' ')}`)
}
