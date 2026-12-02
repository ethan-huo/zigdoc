# Upgrade Guide: Zig 0.16 → 0.17

What breaks when 0.16 code (or 0.16-era memory) meets Zig 0.17. Every "after"
snippet here compiles on 0.17.1. When a name is not listed, ask the compiler
and `zigdoc show <path>` — a failed lookup prints where the name moved.

## Language

| 0.16                                  | 0.17                                                                       |
| ------------------------------------- | -------------------------------------------------------------------------- |
| `[_]u8{0} ** n` (array repetition)    | `@splat(0)` with a typed result: `const zeros: [n]u8 = @splat(0);`         |
| `errdefer \|err\| log(err)`           | removed; wrap the call: `f() catch \|err\| { log(err); return err; }`      |
| `@cImport` / `@cInclude` / `@cDefine` | removed; `b.addTranslateC(...)` in build.zig (see c-interop.md)            |
| `@typeInfo(T).@"struct".fields`       | parallel slices: `field_names`, `field_types`, `field_attrs`, `decl_names` |
| enum info `.fields`, `.is_exhaustive` | `field_names`, `field_values`, `mode` (`.exhaustive` / `.nonexhaustive`)   |
| `std.meta.fields(T)`                  | `@compileError` — use `@typeInfo(T).@"struct".field_names`                 |
| `std.builtin.X`                       | `std.lang.X` (`std.builtin` is a deprecated alias)                         |
| `@shuffle(T, a, b, .{0, 4, 1})`       | mask must be `@Vector(n, i32)`; `~i` selects `b[i]`                        |
| `callconv(.x86_stdcall)`              | `callconv(.{ .x86_stdcall = .{} })`                                        |

New builtins: `@divCeil`, `@backingInt` / `@fromBackingInt` (enum/packed
backing integers).

```zig
const Point = struct { x: i32, y: i32 };

fn fieldCount(comptime T: type) usize {
    return @typeInfo(T).@"struct".field_names.len;
}

fn withLog(ok: bool) !u32 {
    return open(ok) catch |err| {
        std.log.debug("open failed: {t}", .{err});
        return err;
    };
}

test {
    const zeros: [4]u8 = @splat(0);
    inline for (@typeInfo(Point).@"struct".field_names) |name| _ = name;
    _ = zeros;
}
```

## std

| 0.16                                                | 0.17                                                                              |
| --------------------------------------------------- | --------------------------------------------------------------------------------- |
| `std.heap.DebugAllocator(.{})`                      | `std.heap.SafeAllocator` (`DebugAllocator` is deprecated)                         |
| `std.heap.GeneralPurposeAllocator`                  | removed → `SafeAllocator`                                                         |
| `std.heap.stackFallback` / `StackFallbackAllocator` | `std.heap.BufferFirstAllocator.init(&buf, fallback)`                              |
| `std.heap.raw_c_allocator`                          | removed → `std.heap.c_allocator`                                                  |
| `MemoryPoolUnmanaged` and friends                   | `std.heap.MemoryPool(T)` is unmanaged: `.empty`, `create(gpa)`                    |
| `std.Thread.Mutex` / `Condition` / `Pool`           | `std.Io.Mutex` (`.init`, no default fields) / `std.Io.Condition` / `std.Io.Group` |
| `std.Thread.Futex`, `std.Io.Futex`                  | `std.Io.futexWait` / `futexWake` / `futexWaitTimeout`                             |
| `std.time.Timer` / `Instant` / `timestamp`          | `std.Io.Clock.awake.now(io)` → `std.Io.Timestamp`, `durationTo`                   |
| `{D}` duration format                               | `{f}` on a `std.Io.Duration`                                                      |
| `std.meta.intToEnum(E, n)`                          | `std.enums.fromInt(E, n)` → `?E`                                                  |
| `std.json.stringifyAlloc`                           | `std.json.Stringify.valueAlloc(gpa, v, .{})`                                      |
| `std.mem.indexOf`                                   | `std.mem.find` (`indexOf` is a deprecated alias)                                  |
| `std.mem.cutLastScalar`                             | `std.mem.cutScalarLast`                                                           |
| `ArrayList(T) = .{}`                                | compile error (missing fields): use `.empty`                                      |

```zig
var safe: std.heap.SafeAllocator = .init(std.heap.page_allocator, .{});
defer _ = safe.deinit(); // returns the number of leaked allocations
const gpa = safe.allocator();

var buf: [256]u8 = undefined;
var bfa: std.heap.BufferFirstAllocator = .init(&buf, gpa);
const scratch = bfa.allocator();

var mutex: std.Io.Mutex = .init;
mutex.lockUncancelable(io);
defer mutex.unlock(io);

const t0 = std.Io.Clock.awake.now(io);
const elapsed = t0.durationTo(std.Io.Clock.awake.now(io));
std.log.info("took {f}", .{elapsed});
```

## Build system

The build runner was split into a configurer (runs build.zig, serializes
`std.Build.Configuration`) and a maker. User-facing changes:

| 0.16                                                                                      | 0.17                                                     |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `if (b.args) \|args\| run.addArgs(args);`                                                 | `run.addPassthruArgs();`                                 |
| `exe.linkLibC()`                                                                          | `.link_libc = true` in `b.createModule(.{ ... })`        |
| `exe.linkLibrary` / `linkSystemLibrary` / `addIncludePath` / `addObjectFile` / `addRPath` | removed from `Compile`; call them on `exe.root_module`   |
| `b.addFmt(.{ .paths = &.{"src"} })`                                                       | paths are `LazyPath`: `&.{ b.path("src") }`              |
| `run.captureStdOut()`                                                                     | `run.captureStdOut(.{})`                                 |
| `.dest_dir = .{ .custom = "x" }` (InstallArtifact)                                        | `.dest_dir = .{ .override = .{ .custom = "x" } }`        |
| `lazy_path.join(sub)`                                                                     | `lazy_path.join(arena, sub)`                             |
| `b.addRemoveDirTree(...)`                                                                 | removed; e.g. `addSystemCommand(&.{ "rm", "-rf", ... })` |
| `.cwd_relative` LazyPath                                                                  | deprecated; `b.graph.cwdRelativePath(...)`               |

`build.zig.zon` needs `.name` as an enum literal and a `.fingerprint`; let
`zig init --minimal` write it (the fingerprint is derived from the name).

```zig
pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});
    const mod = b.createModule(.{
        .root_source_file = b.path("src/main.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
    });
    mod.addIncludePath(b.path("include"));
    const exe = b.addExecutable(.{ .name = "app", .root_module = mod });
    b.installArtifact(exe);

    const run = b.addRunArtifact(exe);
    run.addPassthruArgs();
    b.step("run", "Run").dependOn(&run.step);

    const fmt = b.addFmt(.{ .paths = &.{ b.path("src"), b.path("build.zig") }, .check = true });
    b.step("fmt", "Check formatting").dependOn(&fmt.step);
}
```

Command line: `--prominent-compile-errors` is gone; `--error-style`,
`--multiline-errors` and `--test-timeout` remain.
