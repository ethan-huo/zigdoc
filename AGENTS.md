# zigdoc

An agent-native CLI (argc on Bun) that documents the Zig std and build.zig
dependencies from the user's own `zig` (0.17+). Architecture and decisions:
[docs/design.md](docs/design.md).

- **Layout** — `src/` is the TS/argc shell; `core/doc.zig` and `core/cfg.zig`
  are wasm glue, inlined into the bundle as text and compiled at runtime by the
  user's zig. `test/fixtures/` is a two-package build.zig project;
  `test/golden/` holds recorded output.
- **Upstream stays upstream.** `core/doc.zig` builds against the installed
  `lib/zig/docs/wasm/Walk.zig` unmodified. Do not vendor, fork or patch
  Walk.zig/Decl.zig, and do not add a native build runner; adapt the glue.
- **Zig code** — run `zigdoc` (this tool) for std APIs before editing `core/`
  or the templates in `src/templates/`. Version-sensitive builtins
  (`@fromBackingInt`, `@backingInt`) stay in the helpers at the top of
  `core/doc.zig`. Never call into the host while holding `*File`/`*Decl`/`*Ast`
  pointers: missing files are returned as a `need` list.
- **Output is the product.** Changing a view means updating the goldens:
  `ZIGDOC_UPDATE_GOLDEN=1 bun test`, then read the diff as an agent would.
  Goldens are byte-compared only on the Zig in `test/golden/ZIG_VERSION`.
- **Building this tool** — use the `argc` skill for schema, handler, stdout
  and release conventions. `src/index.md` is the usage guide served by
  `zigdoc @skill`; `skills/` holds the skills `init`/`skill.install` write into
  user projects (embedded at build time).
- **Checking** — `bun run check` is the whole gate (`@celados/harness`). Fix
  findings; a deliberate exception is
  `// oxlint-disable-next-line <rule> -- <reason>`, never a rule turned off.
- **Releasing** — `.agents/skills/release/SKILL.md`: bump `package.json`
  `version` on `main`; the workflow tags and publishes `dist/zigdoc`.
- **A change is done when the user's local `zigdoc` runs it.** After the
  release, if `command -v zigdoc` finds it, run
  `hq tool.update "{ tools: ['zigdoc'] }"` and check the change with the
  installed binary.
- **Runtime is Bun** — prefer its native APIs; <https://bun.sh/llms.txt>.
