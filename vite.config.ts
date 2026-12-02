import { harness } from '@celados/harness'
import { defineConfig } from 'vite-plus'

// Lint, format and staged checks: `harness @skill` explains the presets
// (solid, convex, react, ...), rules({ ..., reason }) and ignore().
export default defineConfig({
	...harness(),
})
