# zigdoc

Docs for the Zig std and your build.zig dependencies, read from the `zig` on
PATH (Zig 0.17+). Your Zig memory is older than the user's install: check an
API here before writing it.

Read the section for your task, then only that part of the surface:
`zigdoc @schema show`, `zigdoc @schema '{search,modules}'`.

## Looking up an API — `show`

- One query usually answers the task. A type view lists fields, consts,
  `init / deinit`, methods and functions as Zig declarations with the first
  doc sentence; a member view (`std.ArrayList.append`) adds the whole doc and
  its doctest. Group members you need together:
  `zigdoc show 'std.ArrayList.(append, toOwnedSlice, items)'` (quote it).
- Type functions are followed to the struct they return, so
  `std.ArrayList` shows `items` and `.empty`, and `std.ArrayList.append`
  resolves.
- A name you remember from older Zig fails with navigation, not a dead end:
  the deepest prefix that resolved, the same name elsewhere in std and close
  spellings. Take the suggested path as the next query.
- The header line ends with the absolute `file:line` of the definition; read
  the source there when the docs leave a question open.
- Long type docs are clipped to their first lines and deprecated or internal
  members are folded into one line each; `--full` shows everything.

## Finding a name — `search`

- When you know what you want but not where it lives:
  `zigdoc search stdout`, `zigdoc search json stringify` (every word must
  match). Results are ranked by name match, then shorter paths; platform
  namespaces (`std.os.linux`, `std.c`) sink.

## Dependencies — `modules`, `show`

- Inside a build.zig project, a query may start with any module a compile step
  imports, directly or through a dependency: `zigdoc show vaxis.Window`.
  `zigdoc modules` lists those names and their root files.
- zigdoc runs only the configure phase (`zig build --print-configuration-path`).
  A module added with `b.addModule` but imported by no compile step is not
  visible.

## Setting up a project — `init`, `skill.*`

- `zigdoc init` scaffolds an empty directory (build.zig with run/test/fmt
  steps, build.zig.zon from `zig init`, AGENTS.md) and installs the `zig` and
  `zigdoc` skills into `.agents/skills`; `zigdoc skill.install` does only the
  skills, replacing older copies.

## Everywhere

- The first run per Zig version builds the doc core with your zig (~3 s) and
  the first `search` or failed lookup indexes std (~0.5 s); both are cached
  under `~/.cache/zigdoc/<zig version>/`.
- A lookup that finds nothing exits 1 with the navigation on stdout.
  `--format json` returns the raw resolution for scripts.
