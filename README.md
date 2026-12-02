# zigdoc

Docs for the Zig standard library and your build.zig dependencies, for coding
agents and humans. zigdoc reads the sources of the `zig` on your PATH, so what
it shows is what your compiler will accept.

```text
$ zigdoc show std.ArrayList
std.ArrayList · zig 0.17.1 · /opt/homebrew/Cellar/zig/0.17.1/lib/zig/std/array_list.zig:638
fn ArrayList(comptime T: type) type { return array_list.Aligned(T, null); }  // std.ArrayList
fn Aligned(comptime T: type, comptime alignment: ?mem.Alignment) type { return struct {...}; }  // std.array_list.Aligned

A contiguous, growable list of items in memory. ...

fields:
  items: Slice  // Contents of the list.
  capacity: usize  // How many T values this list can hold without allocating additional memory.
consts:
  empty: Self  // An ArrayList containing no elements.
init / deinit:
  fn initCapacity(gpa: Allocator, num: usize) Allocator.Error!Self  // Initialize with capacity to hold exactly `num` elements.
  fn deinit(self: *Self, gpa: Allocator) void  // Release all allocated memory.
methods (60):
  fn append(self: *Self, gpa: Allocator, item: T) Allocator.Error!void  // Extend the list by 1 element.
  ...

$ zigdoc show std.fs.File.stdout
not found: std.fs.File.stdout · zig 0.17.1
resolved up to: std.fs (/opt/homebrew/Cellar/zig/0.17.1/lib/zig/std/fs.zig) — no member `File`
same name elsewhere:
  std.Io.File.stdout  fn stdout() File
```

## Install

Requires [Bun](https://bun.sh) and Zig 0.17 or newer on PATH.

```bash
curl -fsSL https://raw.githubusercontent.com/ethan-huo/zigdoc/main/install.sh | bash
```

## Usage

```bash
zigdoc show std.ArrayList                                  # a type: fields, consts, init/deinit, methods
zigdoc show std.ArrayList.append                           # a member: signature, full doc, doctest
zigdoc show 'std.ArrayList.(append, toOwnedSlice, items)'  # several members at once
zigdoc search json stringify                               # find a name you don't know the path of
zigdoc show vaxis.Window                                   # inside a build.zig project: any imported module
zigdoc modules                                             # which module names a query can start with
zigdoc init                                                # scaffold a Zig project with AGENTS.md and skills
zigdoc skill.install                                       # only the skills, into .agents/skills
```

`zigdoc @skill` prints the agent guide; `zigdoc @schema` the command contract.

## How it works

zigdoc is a Bun script. On first use with a Zig version it compiles two small
WebAssembly cores with your zig: one wraps the official Autodoc walker
(`lib/zig/docs/wasm/Walk.zig`) to resolve symbols, the other reads the build
graph `zig build --print-configuration-path` writes. Both are cached under
`~/.cache/zigdoc/<zig version>/`. Source files are fed to the doc core on
demand, so a lookup parses a handful of files instead of all of std. See
[docs/design.md](docs/design.md).

## Development

```bash
bun install
bun src/main.ts show std.ArrayList
bun run check                       # format, lint, typecheck, dead code, tests
ZIGDOC_UPDATE_GOLDEN=1 bun test     # re-record golden output after a view change
bun run build                       # dist/zigdoc
```
