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
  resolves. A type function that returns different structs on different
  branches lists every candidate instead of guessing; a member lookup through
  it answers `ambiguous` unless all candidates declare it the same way.
- Names that are not plain identifiers use Zig's spelling:
  `zigdoc show 'dep.Quoted.@"one.two"'`. Keywords and primitive names work
  either way (`std.Target.x86.cpu.i386`).
- A name you remember from older Zig fails with navigation, not a dead end:
  the deepest prefix that resolved, the same name elsewhere in std and close
  spellings. Take the suggested path as the next query.
- The header line ends with the absolute `file:line` of the definition; read
  the source there when the docs leave a question open.
- Long type docs are clipped to their first lines and deprecated or internal
  members are folded into one line each; `--full` shows everything.

## Finding a name — `search`

- When you know what you want but not where it lives:
  `zigdoc search stdout`, `zigdoc search 'json stringify'` (every word must
  match). A word matches a symbol's name, path, signature or doc, ranked in
  that order, then shorter paths; platform namespaces (`std.os.linux`,
  `std.c`) sink.
- One meaning, several spellings: join them with `|` and a word matches
  through any of them — `zigdoc search 'process kill|terminate|stop'`. Put
  Zig's own words in the list; habits from other languages miss:

  | intent             | Zig names                                       |
  | ------------------ | ----------------------------------------------- |
  | set up / tear down | `init` `deinit`, `create` `destroy`             |
  | memory             | `alloc` `free` `realloc` `dupe`, `toOwnedSlice` |
  | resources          | `open` `close`, `reader` `writer`, `flush`      |
  | threads, processes | `spawn` `join` `detach`, `kill` `wait`, `exit`  |
  | async work         | `async` `concurrent` `await` `cancel`           |
  | parsing, printing  | `parse…` `format` `print`, `stringify`          |

- Nothing matched: the output lists related names (misspellings and names
  sharing a word of the query; `related` in JSON). A name removed without a
  successor has none; read the release notes or search the intent instead.

## Dependencies — `modules`, `show`

- Inside a build.zig project, a query may start with any module a compile step
  imports, directly or through a dependency: `zigdoc show vaxis.Window`.
  `zigdoc modules` lists those names and their root files. Inside the code,
  every `@import("name")` resolves through its own module's imports, as the
  compiler does. When two modules share a name, a query uses the root
  package's one; `modules` lists the others under `conflicts`.
- `b.addOptions` modules are readable before any build (`build_options.x`);
  other generated modules are marked `generated` and answer `unavailable`
  until `zig build` has produced them.
- zigdoc runs only the configure phase (`zig build --print-configuration-path`).
  A module added with `b.addModule` but imported by no compile step is not
  visible.

## Setting up a project — `init`, `skill.*`

- `zigdoc init` scaffolds an empty directory (build.zig with run/test/fmt
  steps, build.zig.zon from `zig init`, AGENTS.md) and installs the `zig` and
  `zigdoc` skills into `.agents/skills`; `zigdoc skill.install` does only the
  skills. Only the files zigdoc ships are written; other files in those
  directories stay. `init` never overwrites an existing file and lists it
  under `kept`.

## Everywhere

- The first run per Zig version builds the doc core with your zig (~3 s) and
  the first `search` or failed lookup indexes std (~0.5 s); both are cached
  under `~/.cache/zigdoc/<zig version>/`.
- A lookup that finds nothing exits 1 with the navigation on stdout; so do
  `ambiguous`, an alias `cycle` and an `unavailable` module. Suggestions are
  only paths that resolve back to the same declaration.
- `search` inside a broken build project still answers from std and says the
  project part is missing (`project.indexed: false` in JSON).
- `--format json` returns the raw resolution for scripts.
