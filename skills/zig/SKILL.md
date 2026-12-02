---
name: zig
description: Up-to-date Zig programming language patterns for version 0.17.x (0.17.1). Use when writing, reviewing, or debugging Zig code, working with build.zig and build.zig.zon files, or using comptime metaprogramming. Critical for avoiding outdated patterns from training data — including 0.17 changes (@cImport removed and b.addTranslateC deprecated in favor of external translate-c package, errdefer |err| capture and ** array multiplication removed, b.args removed for addPassthruArgs(), @backingInt/@fromBackingInt, @hasDecl pub-only, @bitCast logical bit representation & no extern struct/union, std.builtin→std.lang with SoA Type and lowercase std.lang.Optimize tags, SafeAllocator/BufferFirstAllocator, Allocator.print, std.zon.parse options struct, std.mem.containsAtLeastScalar argument swap, ArrayList.last) as well as 0.16 foundations (std.Io interface, Juicy Main std.process.Init, io.async/Group/Queue/Select/Batch, fs/process/sync migrations).
---

# Zig Language Reference (v0.17.1)

Zig evolves rapidly. Training data contains outdated patterns that cause compilation errors. This skill documents breaking changes and correct modern patterns for **Zig 0.17.1**.

See **[Upgrade Guide: 0.16 → 0.17](references/upgrade-0.16-to-0.17.md)** for 0.17 migration steps (and **[Upgrade Guide: 0.15 → 0.16](references/upgrade-0.15-to-0.16.md)** if jumping from 0.15).

## Critical: Zig 0.17 Changes (0.17.0 / 0.17.1)

| Legacy (0.16 and earlier)                               | Modern (0.17.x)                                                                                  | Status                 |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------- |
| `@cImport(...)`                                         | External `translate-c` package (`zig fetch --save`)                                              | **Removed** (0.17.0)   |
| `b.addTranslateC(...)`                                  | `@import("translate_c").Translator.init(...)`                                                    | **Deprecated**         |
| `errdefer \|err\| { ... }`                              | Split inner helper fn + `catch \|err\| { ... }`                                                  | **Removed** (0.17.0)   |
| `[1]u8{0} ** N`                                         | `[N]u8 = @splat(0)`                                                                              | **Removed** (0.17.0)   |
| `void{}` / `i0`                                         | `{}` / `u0`                                                                                      | **Removed** (0.17.0)   |
| `if (b.args) \|args\| run.addArgs(args)`                | `run.addPassthruArgs()`                                                                          | **Removed** (0.17.0)   |
| `b.build_root` / `LazyPath.basename` / `getDisplayName` | `b.root` / removed / `"{f}"`                                                                     | Breaking (0.17.0)      |
| `run.addPrefixed*Arg(...)`                              | `run.add*Arg2(..., .{ .prefix = ... })`                                                          | Deprecated             |
| `b.findProgram` (poisons configure cache)               | `b.findProgramLazy`                                                                              | Prefer lazy            |
| `@intFromEnum` / `@enumFromInt`                         | `@backingInt` / `@fromBackingInt` (`std.meta.BackingInt`)                                        | Deprecated             |
| `@bitCast(extern_struct)` / byte-level array bitCast    | Logical bits only; use `@ptrCast` for `extern struct`/`union`                                    | Audit arrays/vectors   |
| `@hasDecl(T, name)` same-file private decls             | Returns `true` **only for `pub` decls**                                                          | Silent behavior change |
| `std.builtin.*` / `info.@"struct".fields`               | `std.lang.*` / SoA (`field_names`, `field_types`, `field_attrs`)                                 | Deprecated / Breaking  |
| `OptimizeMode.Debug` / `.ReleaseFast`                   | `std.lang.Optimize.debug` / `.fast` (`.safe`, `.small`)                                          | Breaking (`==`/`!=`)   |
| `builtin.cpu` / `os` / `abi` / `object_format`          | `builtin.target.cpu` / `os` / `abi` / `ofmt`                                                     | Deprecated             |
| `std.heap.DebugAllocator` / `Check`                     | `std.heap.SafeAllocator` (fixed arm64 deadlock in 0.17.1)                                        | Deprecated             |
| `std.heap.StackFallbackAllocator` / `stackFallback`     | `std.heap.BufferFirstAllocator.init(&buf, gpa)`                                                  | **Removed** (0.17.0)   |
| `std.fmt.allocPrint(alloc, ...)`                        | `alloc.print(...)` / `alloc.printSentinel(...)`                                                  | Moved                  |
| `list.getLast()` / `getLastOrNull()`                    | `list.last().?` / `list.last()` (+ `lastPtr()`)                                                  | Deprecated             |
| `std.bit_set.*BitSet` / `.initEmpty()`                  | `std.bit_set.{Integer,Array,Static,Dynamic}` / `.empty`                                          | Renamed / **Removed**  |
| `std.zon.parse.fromSliceAlloc`                          | `std.zon.parse.fromSlice(T, .{ .gpa = ..., .arena = ..., .source = ..., .diagnostics = &diag })` | Reworked               |
| `std.mem.containsAtLeastScalar(T, s, min, elem)`        | `std.mem.containsAtLeastScalar(T, s, elem, min)`                                                 | **SILENT FOOTGUN**     |

Also watch out in 0.17:

- `ArrayList.toOwnedSlice(gpa)` transfers slice ownership and resets `.items.len = 0` — always capture its return value rather than reading `list.items` afterward.
- `slice.*` and `*const [N]T` coercion now work on `comptime`-length slices.
- `@divCeil(a, b)` and `@SpirvType(opts)` are new builtins; `std.lang.Optimize.runtimeSafety` is preferred over `std.debug.runtime_safety`.

## Critical: std.Io Interface (0.16.0)

**ALL I/O now requires an `Io` parameter.** This is the single biggest change in 0.16.

### "Juicy Main" — New Entry Point

```zig
const std = @import("std");

pub fn main(init: std.process.Init) !void {
    const gpa = init.gpa;       // pre-initialized allocator
    const io = init.io;         // I/O instance
    const arena = init.arena;   // permanent arena allocator

    try std.Io.File.stdout().writeStreamingAll(io, "Hello\n");

    const args = try init.minimal.args.toSlice(init.arena.allocator());
    std.log.info("{d} env vars", .{init.environ_map.count()});
}
```

Three valid `main` signatures:

- `pub fn main() !void` — no args/env access
- `pub fn main(init: std.process.Init.Minimal) !void` — raw argv + environ
- `pub fn main(init: std.process.Init) !void` — full: gpa, io, arena, environ_map

### Getting Io Without Juicy Main

```zig
var threaded: std.Io.Threaded = .init_single_threaded;
const io = threaded.io();
```

For tests: use `std.testing.io`.

### Structured Concurrency

- `io.async(fn, args)` — create async task (portable, infallible; may run sequentially on single-threaded)
- `io.concurrent(fn, args)` — **require** true concurrency (can fail with `error.ConcurrencyUnavailable`)
- Both return `Future(T)` with `.await(io)` and `.cancel(io)` methods

```zig
// Future — async function call (correct defer pattern for resource cleanup)
var task = io.async(doWork, .{args});
defer if (task.cancel(io)) |resource| resource.deinit() else |_| {};
const result = try task.await(io);

// Group — many tasks, shared lifetime, O(1) overhead
var group: std.Io.Group = .init;
defer group.cancel(io);
for (items) |item| group.async(io, processItem, .{ io, item });
try group.await(io);
```

Also: `Queue(T)` (MPMC thread-safe), `Select` (wait for first completion), `Batch` (low-level operation concurrency).

**Cancelation** is a first-class concept: `error.Canceled` is in all I/O error sets. Use `task.cancel(io)` / `group.cancel(io)`. For long CPU-bound work: `io.checkCancel()`. To protect critical sections: `io.swapCancelProtection()`.

### Key Migrations

| 0.15                                  | 0.16                                                                    |
| ------------------------------------- | ----------------------------------------------------------------------- |
| `std.io`                              | `std.Io` (capital I)                                                    |
| `std.fs.Dir` / `std.fs.File`          | `std.Io.Dir` / `std.Io.File`                                            |
| `std.fs.cwd()`                        | `std.Io.Dir.cwd()`                                                      |
| `file.close()`                        | `file.close(io)`                                                        |
| `std.crypto.random`                   | `io.random(&buf)` / `io.randomSecure(&buf)`                             |
| `std.time.Instant` / `Timer`          | `std.Io.Timestamp`                                                      |
| `std.Thread.Pool`                     | Removed — use `std.Io.Group` / `io.async`                               |
| `std.Thread.Mutex`                    | `std.Io.Mutex`                                                          |
| `std.Thread.Condition`                | `std.Io.Condition`                                                      |
| `std.Thread.Semaphore`                | `std.Io.Semaphore`                                                      |
| `std.Thread.RwLock`                   | `std.Io.RwLock`                                                         |
| `std.Thread.ResetEvent`               | `std.Io.Event`                                                          |
| `std.Thread.WaitGroup`                | `std.Io.Group`                                                          |
| `std.Thread.Futex`                    | `std.Io.futexWait` / `std.Io.futexWake`                                 |
| `std.once`                            | Removed — avoid globals or hand-roll                                    |
| `std.os.environ`                      | `init.environ_map` from main                                            |
| `std.process.getCwd`                  | `std.process.currentPath(io, buf)`                                      |
| `std.process.Child.init` + `.spawn()` | `std.process.spawn(io, .{...})`                                         |
| `std.process.Child.run`               | `std.process.run(allocator, io, .{...})`                                |
| `std.process.execv`                   | `std.process.replace(io, .{...})`                                       |
| `std.http.Client{.allocator=a}`       | `std.http.Client{.allocator=a, .io=io}`                                 |
| `std.mem.indexOf`                     | `std.mem.find`                                                          |
| `std.posix.*` (mid-level wrappers)    | Removed — use `std.Io` or `std.posix.system`                            |
| `fs.getAppDataDir`                    | Removed — use [known-folders](https://github.com/ziglibs/known-folders) |
| `fs.File.Mode`                        | `std.Io.File.Permissions`                                               |
| `fs.Dir.makeDir`                      | `std.Io.Dir.createDir`                                                  |
| `fs.Dir.atomicFile`                   | `std.Io.Dir.createFileAtomic`                                           |
| `fs.openSelfExe`                      | `std.process.openExecutable`                                            |
| Fuzz `[]const u8` param               | `*std.testing.Smith`                                                    |

## Critical: Removed & Deprecated Features

### `usingnamespace` - REMOVED (0.15+)

```zig
// WRONG — use explicit re-exports
const other = @import("other.zig");
pub const foo = other.foo;
```

### `async`/`await` - REMOVED (0.15+)

Keywords removed. Concurrency now via `std.Io` (Future, Group, Batch).

### `@Type` - REMOVED (0.16.0)

Replaced with individual builtins:

```zig
// WRONG
@Type(.{ .int = .{ .signedness = .unsigned, .bits = 10 } })

// CORRECT
@Int(.unsigned, 10)
```

| Old                            | New                                                |
| ------------------------------ | -------------------------------------------------- |
| `@Type(.{ .int = ... })`       | `@Int(signedness, bits)`                           |
| `@Type(.enum_literal)`         | `@EnumLiteral()`                                   |
| `@Type(.{ .@"struct" = ... })` | `@Struct(layout, BackingInt, names, types, attrs)` |
| `@Type(.{ .@"union" = ... })`  | `@Union(layout, TagType, names, types, attrs)`     |
| `@Type(.{ .@"enum" = ... })`   | `@Enum(TagInt, mode, names, values)`               |
| `@Type(.{ .pointer = ... })`   | `@Pointer(size, attrs, Element, sentinel)`         |
| `@Type(.{ .@"fn" = ... })`     | `@Fn(param_types, param_attrs, ReturnType, attrs)` |
| `std.meta.Tuple`               | `@Tuple(&.{ T1, T2 })`                             |

No `@Float`, `@Array`, `@Opaque`, `@Optional`, `@ErrorUnion`, `@ErrorSet` — use literal syntax.
Error sets can **no longer be reified** — use `error{ ... }` syntax.

### `@intFromFloat` - DEPRECATED (0.16.0)

Use `@trunc` instead. `@floor`/`@ceil`/`@round`/`@trunc` now convert float → int directly:

```zig
const x: u8 = @trunc(value);   // truncate toward zero
const y: u8 = @round(value);   // round to nearest
```

### `@cImport` - REMOVED (0.17.0)

`@cImport` (deprecated in 0.16) is removed in 0.17.0, and `b.addTranslateC` is deprecated in favor of the official external ZSF `translate-c` package:

```zig
// Fetch once: zig fetch --save git+https://codeberg.org/ziglang/translate-c#zig-0.17.x

// build.zig (0.17+)
const Translator = @import("translate_c").Translator;

const translate_c = b.dependency("translate_c", .{});
const translator: Translator = .init(translate_c, .{
    .c_source_file = b.path("src/c.h"),
    .target = target,
    .optimize = optimize,
    .link_system_libs = &.{.{ .name = "mylib" }},
});
exe.root_module.addImport("c", translator.mod);

// source
const c = @import("c");
```

### `GenericReader`/`AnyReader`/`FixedBufferStream` - REMOVED (0.16.0)

```zig
// Use std.Io.Reader / std.Io.Writer directly
var r: std.Io.Reader = .fixed(data);
var w: std.Io.Writer = .fixed(buffer);
```

### `std.Thread.Pool` - REMOVED (0.16.0)

Use `std.Io.Group` / `io.async` instead.

### `std.heap.ThreadSafe` - REMOVED (0.16.0)

ArenaAllocator is now thread-safe and lock-free by default.

## Critical: I/O Reader/Writer API

`std.Io.Writer` and `std.Io.Reader` are **non-generic** with buffer in the interface.

### Writing to stdout

```zig
try std.Io.File.stdout().writeStreamingAll(io, "Hello\n");
```

### Buffered file writing

```zig
var buf: [4096]u8 = undefined;
var file_writer = file.writer(io, &buf);
try file_writer.interface.print("value: {d}\n", .{42});
try file_writer.flush();
```

### Reading from file

```zig
var buf: [4096]u8 = undefined;
var file_reader = file.reader(io, &buf);
const r = &file_reader.interface;

while (try r.takeDelimiter('\n')) |line| {
    // process line
}
```

### Fixed Buffer (no file)

```zig
var buf: [256]u8 = undefined;
var w: std.Io.Writer = .fixed(&buf);
try w.print("Hello {s}", .{"world"});
const result = w.buffered();

var r: std.Io.Reader = .fixed("hello\nworld");
const line = (try r.takeDelimiter('\n')).?;
```

## Critical: Build System

### Module-based builds (0.15+)

```zig
b.addExecutable(.{
    .name = "app",
    .root_module = b.createModule(.{
        .root_source_file = b.path("src/main.zig"),
        .target = target,
        .optimize = optimize,
    }),
});
```

### C translation & passthrough args (0.17.0)

```zig
const Translator = @import("translate_c").Translator;

const translate_c = b.dependency("translate_c", .{});
const translator: Translator = .init(translate_c, .{
    .c_source_file = b.path("src/c.h"),
    .target = target,
    .optimize = optimize,
    .link_system_libs = &.{.{ .name = "mylib" }},
});
exe.root_module.addImport("c", translator.mod);

const run_cmd = b.addRunArtifact(exe);
run_cmd.addPassthruArgs(); // replaces removed `if (b.args)`
```

### Build system & package management changes (0.16–0.17)

- Configurer/Maker process split with binary cache (`zig cache-cat`, `--print-configuration`, `--listen=-` Build Server Protocol; custom build runner removed)
- Configure cache poisoning: use `b.findProgramLazy` instead of `b.findProgram`, or declare `b.dependOnFileContents` / `b.dependOnDirectoryContents`
- `b.build_root` → `b.root`; `b.pathList(&.{ ... })` for `Fmt` paths; `Step.Options.addOptionPathDirectory`; `Run` `*Arg2` replaces `addPrefixed*Arg`
- `zig fetch` writes to global cache only unless `--save` is passed; `--pkg-path` / `ZIG_LOCAL_PKG_DIR` override local package dir (`zig build` still populates local `zig-pkg/`)
- `build.zig.zon` **fingerprint field required**; `zig build --fork=[path]` for local overrides; `--error-style minimal` replaces `--prominent-compile-errors`

See **[std.Build reference](references/std-build.md)** for complete build system documentation.

## Critical: Container Initialization

**Never use `.{}` for containers.** Use `.empty` or `.init`:

```zig
var list: std.ArrayList(u32) = .empty;
var map: std.AutoHashMapUnmanaged(u32, u32) = .empty;
var gpa: std.heap.SafeAllocator = .init(std.heap.page_allocator, .{});
var arena = std.heap.ArenaAllocator.init(std.heap.page_allocator);
```

### Naming Changes (0.15–0.17)

- **`std.ArrayListUnmanaged` → `std.ArrayList`** (Unmanaged is now default; `last()`/`lastPtr()` replace `getLastOrNull()`/`getLast()` in 0.17)
- **`std.heap.GeneralPurposeAllocator` → `DebugAllocator` → `SafeAllocator`** (0.17; use `.init(backing, .{})`)
- **`std.heap.StackFallbackAllocator` → `std.heap.BufferFirstAllocator`** (0.17)
- **`std.bit_set.*BitSet` → `std.bit_set.{Integer,Array,Static,Dynamic}`** with `.empty`/`.full` (0.17)

### Container Renames (0.16.0)

- `ArrayHashMap`/`AutoArrayHashMap`/`StringArrayHashMap` — **removed**
- `AutoArrayHashMapUnmanaged` → `array_hash_map.Auto`
- `StringArrayHashMapUnmanaged` → `array_hash_map.String`
- PriorityQueue/PriorityDequeue: `init` → `.empty`, `add` → `push`, `remove` → `pop`

## Critical: Format Strings

`{f}` required to call format methods:

```zig
std.debug.print("{f}", .{std.zig.fmtId("x")});
```

Format method signature:

```zig
pub fn format(self: @This(), writer: *std.Io.Writer) std.Io.Writer.Error!void
```

## Language Features

### Packed Type Changes (0.16.0)

- **Pointers forbidden** in packed structs/unions — use `usize` + `@ptrFromInt`
- **Unused bits forbidden** in packed unions — all fields must have same `@bitSizeOf`
- **Explicit backing type required** in extern contexts — `enum(u8)`, `packed struct(u8)`
- Explicit backing integers now allowed on packed unions — `packed union(u16)`

### Small Int → Float Coercion (0.16.0)

```zig
var x: u24 = 123;
var f: f32 = x;  // OK — u24 fits in f32 significand; u25+ still needs @floatFromInt
```

### Float Builtins Forward Result Type (0.16.0)

```zig
const x: f64 = @sqrt(@floatFromInt(N));  // f64 forwarded through @sqrt
```

### Local Address Returns — Compile Error (0.16.0)

```zig
fn foo() *i32 {
    var x: i32 = 1234;
    return &x;  // error: returning address of expired local variable
}
```

### Runtime Vector Indexes Forbidden (0.16.0)

Coerce vector to array before indexing with runtime values.

### Decl Literals (0.14.0+)

```zig
const a: S = .default;      // S.default
const b: S = .init(42);     // S.init(42)
```

### Labeled Switch (0.14.0+)

```zig
state: switch (initial) {
    .idle => continue :state .running,
    .running => if (done) break :state result else continue :state .running,
    .@"error" => return error.Failed,
}
```

### Other 0.14.0+ Changes

- `@branchHint(.cold)` replaces `@setCold(true)`
- `@export(&foo, .{ .name = "bar" })` — takes pointer
- `@fence` removed — use stronger atomic orderings
- Inline asm clobbers are typed: `.{ .rcx = true, .r11 = true }`

## Quick Fixes

| Error                                                                                        | Fix                                                                   |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `no field named 'root_source_file'`                                                          | Use `root_module = b.createModule(.{...})`                            |
| `returning address of expired local variable`                                                | Heap-allocate or accept caller buffer                                 |
| `@Type` deprecated / removed                                                                 | Use `@Int`, `@Struct`, `@Union`, `@Enum`, `@Pointer`, `@Fn`, `@Tuple` |
| `@intFromFloat` deprecated                                                                   | Use `@trunc` (or `@round`, `@floor`, `@ceil`)                         |
| `@cImport` removed / `addTranslateC` deprecated                                              | Use external `translate-c` package (`Translator.init(...)`)           |
| `errdefer \|err\|` syntax error                                                              | Split into inner fn + `catch \|err\|`                                 |
| `binary operator '*' has whitespace on one side, but not the other` on `**`                  | Use `@splat(val)` with typed array target                             |
| `no field named 'args' in struct 'Build'`                                                    | Use `run_cmd.addPassthruArgs()`                                       |
| `no field named 'fields' in struct 'lang.Type.Struct'`                                       | Use SoA `field_names`, `field_types`, `field_attrs`                   |
| `{}` prints the struct (`.{ ... }`) instead of calling its `format` method                   | Use `{f}` (`"{qf}"` for quoted)                                       |
| `use of undefined value here causes illegal behavior`                                        | Arithmetic on `undefined` is now illegal                              |
| `parameter of type '...' not allowed in function with calling convention` (implicit backing) | Add explicit backing type: `enum(u8)`, `packed struct(u8)`            |
| `packed structs cannot contain fields of type '*u8'`                                         | Use `usize` + `@ptrFromInt`/`@intFromPtr`                             |
| `cannot @bitCast from '...'` (extern struct)                                                 | Use `@ptrCast(&bytes)` or `extern union`                              |
| `@hasDecl` false for private same-file decl                                                  | Make decl `pub`; `@hasDecl` is `pub`-only in 0.17                     |
| `std.Thread.Pool` not found                                                                  | Use `std.Io.Group` / `io.async`                                       |
| `std.fs.Dir` / `std.fs.File`                                                                 | Use `std.Io.Dir` / `std.Io.File`                                      |
| `std.io.getStdOut`                                                                           | Use `std.Io.File.stdout()`                                            |
| `std.process.getCwd`                                                                         | Use `std.process.currentPath(io, buf)`                                |
| `std.process.Child.init`                                                                     | Use `std.process.spawn(io, .{...})`                                   |
| `std.process.execv`                                                                          | Use `std.process.replace(io, .{...})`                                 |
| `std.mem.indexOf`                                                                            | Use `std.mem.find`                                                    |
| `fs.getAppDataDir`                                                                           | Removed — use `known-folders` package                                 |
| `std.crypto.random`                                                                          | Use `io.random(&buf)` or `std.Random.IoSource`                        |
| `std.once`                                                                                   | Removed — hand-roll or avoid globals                                  |
| `builtin.subsystem`                                                                          | Removed — determine at runtime if needed                              |
| `sanitize_c = true`                                                                          | Use `.full`, `.trap`, or `.off`                                       |
| `std.fmt.Formatter`                                                                          | Renamed to `std.fmt.Alt`                                              |
| `FileTooBig` from readFileAlloc                                                              | Now `StreamTooLong`; param order changed                              |

## New APIs in 0.16 & 0.17 (Not in Training Data)

These APIs are **post-0.15** (0.16–0.17) — agents often get them wrong from older training data.

| API                                                                   | Purpose                                                                                 | Version |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------- |
| `std.heap.SafeAllocator` / `BufferFirstAllocator`                     | Replaces `DebugAllocator` and removed `StackFallbackAllocator`                          | 0.17    |
| `@backingInt` / `@fromBackingInt` / `std.meta.BackingInt`             | Replaces deprecated `@intFromEnum` / `@enumFromInt`; supports tagged unions             | 0.17    |
| `@divCeil` / `@SpirvType`                                             | Ceil integer division builtin; first-class SPIR-V types                                 | 0.17    |
| `std.lang` (`Type` SoA, `Optimize`)                                   | Replaces `std.builtin` (`field_names`/`field_types`, `.debug`/`.safe`/`.fast`/`.small`) | 0.17    |
| `Allocator.print` / `printSentinel`                                   | Moved from `std.fmt.allocPrint*`                                                        | 0.17    |
| `run.addPassthruArgs()` / `b.findProgramLazy` / `b.pathList`          | Configurer/Maker split build APIs without cache poisoning                               | 0.17    |
| `std.zon.parse.fromSlice` / `updateFromSlice`                         | Arena+diag options struct parser & layered config updates                               | 0.17    |
| `std.Io` / `std.process.Init`                                         | All I/O takes `io`; Juicy Main pre-initializes `gpa`, `io`, `arena`, `environ_map`      | 0.16    |
| `io.async` / `io.concurrent` / `Group` / `Queue` / `Select` / `Batch` | Structured concurrency (replaces async/await & `Thread.Pool`)                           | 0.16    |
| `std.Io.Dir.walkSelectively` / `createFileAtomic`                     | Filtered directory walk & atomic file replacement                                       | 0.16    |
| `std.Io.File.MemoryMap` / `std.Random.IoSource` / `io.randomSecure`   | Mapped file I/O and Io-backed RNG                                                       | 0.16    |
| `std.process.spawn` / `replace` / `lockMemory`                        | Redesigned child process & memory locking APIs                                          | 0.16    |
| `std.testing.Smith`                                                   | Fuzzer input interface: `.value(T)`, `.eos()`, `.bytes()`, `.slice()`                   | 0.16    |
| `std.mem.cut*` / `std.compress.flate`                                 | Slicing helpers; deflate compression & decompression                                    | 0.16    |

### Io Implementations

| Implementation | Status               | Use                                                 |
| -------------- | -------------------- | --------------------------------------------------- |
| `Io.Threaded`  | **Production-ready** | Thread-based; chosen by Juicy Main                  |
| `Io.Evented`   | Experimental WIP     | M:N threading / green threads / stackful coroutines |
| `Io.Uring`     | Proof-of-concept     | Linux io_uring backend                              |
| `Io.Kqueue`    | Proof-of-concept     | BSD/macOS kqueue backend                            |
| `Io.Dispatch`  | Proof-of-concept     | macOS Grand Central Dispatch backend                |
| `Io.failing`   | Complete             | Simulates system with no I/O — for testing          |

## Standard Library: Use `zigdoc`

**For standard library API details, use `zigdoc <symbol>` instead of loading references.** It provides up-to-date documentation for any std symbol and imported modules:

```
zigdoc std.ArrayList
zigdoc std.mem.Allocator
zigdoc std.Io.Dir
zigdoc std.heap.ArenaAllocator
```

The references below cover what zigdoc cannot: language semantics, patterns, pitfalls, and migration guidance.

## References

### Language

- **[Language Basics](references/language.md)** — types, control flow, error handling, optionals, structs, enums, unions, pointers, slices, comptime
- **[Built-in Functions](references/builtins.md)** — all `@` builtins including type constructors, `@backingInt`/`@fromBackingInt`, `@divCeil`, `@SpirvType`
- **[Comptime](references/comptime.md)** — SoA type reflection (`std.lang.Type`), type creation, `@hasDecl` visibility, loop variants, branch elimination
- **[Style Guide](references/style-guide.md)** — naming conventions, `zig fmt`, doc comments

### Patterns & Review

- **[Zig Patterns](references/patterns.md)** — **Load when writing new code.** Idioms for memory, I/O, closures, generics, polymorphism, safety, performance
- **[Code Review](references/code-review.md)** — **Load when reviewing code.** Confidence-ranked checklist: always-flag vs suggest. Includes 0.14–0.17 migration checks
- **[Memory Management](references/memory-management.md)** — ownership rules, `SafeAllocator`/`BufferFirstAllocator`, arena patterns, dangling pointer pitfalls, defer/errdefer, C FFI boundaries, leak detection
- **[Allocator Selection](references/std-allocators.md)** — which allocator to choose, naming conventions (gpa/arena/scratch), common compositions

### Build & Interop

- **[std.Build](references/std-build.md)** — build.zig, Configurer/Maker cache purity, modules, dependencies, build.zig.zon, steps, options, C/C++ integration
- **[C Interop](references/c-interop.md)** — `export fn`, static/dynamic libs, headers, XCFramework, external `translate-c` package in 0.17

### Migration

- **[Upgrade 0.16 → 0.17](references/upgrade-0.16-to-0.17.md)** — **Load when upgrading to 0.17.1.** External `translate-c`, `errdefer |err|` & `**` removal, `addPassthruArgs()`, `SafeAllocator`, `BufferFirstAllocator`, SoA `std.lang.Type`, `std.lang.Optimize`, `@bitCast`/`@hasDecl`/`containsAtLeastScalar` pitfalls
- **[Upgrade 0.15 → 0.16](references/upgrade-0.15-to-0.16.md)** — std.Io interface, Juicy Main, concurrency/cancelation, fs→Io migration, process API, container renames, @Type→builtins, fuzzer Smith
