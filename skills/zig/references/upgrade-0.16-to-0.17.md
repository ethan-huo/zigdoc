# Upgrading from Zig 0.16 to 0.17 (and 0.17.1)

Comprehensive migration guide from Zig 0.16.x to **Zig 0.17.0 / 0.17.1**. Zig 0.17 focuses on language stabilization, build system speed (Configurer/Maker process split and binary cache), externalizing C translation, and standard library cleanup.

Zig 0.17.1 (2026-11-03) is a patch release on top of 0.17.0 (2026-10-02) fixing 57+ regressions and upgrade blockers. Prefer **0.17.1** over 0.17.0.

## Migration Priority

1. **Removed syntax (immediate compile errors)** — `@cImport`, `errdefer |err|`, array multiplication `**`, `void{}`, `i0`
2. **Build system breaking changes** — `b.args` → `addPassthruArgs()`, `b.addTranslateC` → external `translate-c` package, `b.build_root` → `b.root`, `Fmt` paths → `b.pathList()`, `addPrefixed*Arg` → `*Arg2`, `Options.addOptionPath*`
3. **`@bitCast` semantic & safety audit** — endian-agnostic logical bits (audit arrays/vectors!), forbids `extern struct`/`extern union`, safety-checks enum tags
4. **`@hasDecl` visibility change** — now returns `true` **only for `pub` declarations**, even in the same file
5. **`std.builtin` → `std.lang` + SoA `Type` + lowercase `Optimize`** — breaks comptime reflection and build/optimize comparisons
6. **Stdlib renames & removals** — `SafeAllocator`, `BufferFirstAllocator`, `Allocator.print`, `ArrayList.last`, `std.bit_set`, `std.zon.parse`, `HostName.fromUri`
7. **Silent behavior footgun** — `std.mem.containsAtLeastScalar` swapped `(element, minimum)` argument order!

---

## 1. Language Changes

### 1.1 `@cImport` Removed; C Translation Moved to External Package

`@cImport`, `@cInclude`, `@cDefine`, and `@cUndef` were deprecated in 0.16 and are **removed in 0.17.0**. Furthermore, `b.addTranslateC` is deprecated in favor of the official external ZSF `translate-c` package:

```bash
zig fetch --save git+https://codeberg.org/ziglang/translate-c#zig-0.17.x
```

```zig
// build.zig — 0.16 (deprecated in 0.17)
// const translate_c = b.addTranslateC(.{
//     .root_source_file = b.path("src/c.h"),
//     .target = target,
//     .optimize = optimize,
// });
// const c_module = translate_c.createModule();
// c_module.linkSystemLibrary("glfw", .{});

// build.zig — 0.17
const std = @import("std");
const Translator = @import("translate_c").Translator;

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    const translate_c = b.dependency("translate_c", .{});
    const translator: Translator = .init(translate_c, .{
        .c_source_file = b.path("src/c.h"),
        .target = target,
        .optimize = optimize,
        .link_system_libs = &.{
            .{ .name = "glfw" },
        },
    });

    const exe = b.addExecutable(.{
        .name = "app",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
            .imports = &.{
                .{ .name = "c", .module = translator.mod },
            },
        }),
    });
    _ = exe;
}
```

### 1.2 `errdefer |err|` Capture Removed

`errdefer` can no longer capture `|err|`. Split the fallible body into an inner helper function and handle the error with `catch |err|`:

```zig
// 0.16 (compile error in 0.17)
fn processOneTarget(job: Job) void {
    // errdefer |err| std.debug.panic("panic: {s}", .{@errorName(err)});
    _ = job;
}

// 0.17
fn processOneTarget(job: Job) void {
    processOneTargetInner(job) catch |err| {
        std.debug.panic("panic: {s}", .{@errorName(err)});
    };
}

fn processOneTargetInner(job: Job) !void {
    const target = job.target;
    _ = target;
}
```

### 1.3 Array Multiplication `**` Removed → `@splat`

Use `@splat` with explicit result type instead of `**`:

```zig
// 0.16 (compile error in 0.17):
// var zeros = [1]u8{0} ** 100;
// .data = [1]f32{0} ** data_size,

// 0.17:
var zeros: [100]u8 = @splat(0);
// Struct field initialization:
// .data = @splat(0),
```

Note: `**` for string/array literals can still appear in `const` array types by writing explicit array length + `@splat`.

### 1.4 `@backingInt` and `@fromBackingInt` Replace `@intFromEnum` / `@enumFromInt`

`@intFromEnum` and `@enumFromInt` are deprecated (auto-upgraded by `zig fmt`).

- `@backingInt(val)` works on all enums, tagged unions (returns backing int of active tag), and bitpacks (`packed struct` / `packed union`) with **explicit** backing integer types (`packed struct(u16)`).
- `@fromBackingInt(int)` infers its result type (enum or explicit-backed bitpack) and takes an argument of that exact backing integer type; invalid enum tags or `undefined` trigger safety-checked Illegal Behavior for enums.
- `std.meta.BackingInt(T)` returns the backing integer type produced by `@backingInt`.
- Empty enums (`enum {}`) must now use `noreturn` if an explicit backing type is given (`enum(noreturn) {}`), because they are uninstantiable.

```zig
// 0.16 (deprecated in 0.17):
// return @enumFromInt(idx);
// const raw = @intFromEnum(handle);

// 0.17:
return @fromBackingInt(@as(u32, @intCast(idx)));
const raw = @backingInt(handle);
```

### 1.5 `@bitCast` Redefined (Silent Audit Needed!)

In 0.17.0, `@bitCast` reinterprets the **endian-agnostic logical bit representation** rather than raw memory bytes:

- **Logical bit types:** `void`, `bool`, integers (not `comptime_int`), floats (not `comptime_float`), explicit-integer-backed `enum(T)` / `packed struct(T)` / `packed union(T)`, and arrays/vectors of those.
- **Silent behavior change:** Elements in arrays/vectors are concatenated starting from index 0 (LSB → MSB). Behavior matches 0.16 on little-endian targets, **but changes on big-endian targets without a compile error** — audit all array/vector `@bitCast` uses!
- **Forbids `extern struct` and `extern union`:** Use `@ptrCast` or an `extern union` for in-memory type punning:

```zig
const TwoBytes = extern struct { b0: u8, b1: u8 };

// 0.16 (error in 0.17: cannot @bitCast from 'TwoBytes')
// const int: u16 = @bitCast(bytes);

// 0.17: use @ptrCast for in-memory reinterpretation
const bytes: TwoBytes = .{ .b0 = 0x12, .b1 = 0xAB };
const int_ptr: *align(1) const u16 = @ptrCast(&bytes);
const int = int_ptr.*;
```

- `@bitCast` to an `enum` now also safety-checks for invalid tag values.

### 1.6 `@hasDecl` Returns `true` Only for `pub` Declarations

Previously `@hasDecl(T, "name")` returned `true` for private declarations if called in the same file as `T`. In 0.17.0, `@hasDecl` returns `true` **only for `pub` declarations**, regardless of file:

```zig
const Foo = struct {
    bar: i32,
    const baz = 1;       // private
    pub var quux = "x";  // public
};

// In 0.17, even inside the same file:
// @hasDecl(Foo, "bar")  == false (field, not decl)
// @hasDecl(Foo, "baz")  == false (not pub!)
// @hasDecl(Foo, "quux") == true
```

### 1.7 Other Language Changes

- **Comptime-length slice dereference:** A slice with comptime-known length can be dereferenced (`slice.*`) and coerced to `*const [N]T`:
  ```zig
  const slice: []const u16 = &.{ 1, 2, 3 };
  const array: [3]u16 = slice.*;
  const array_ptr: *const [3]u16 = slice;
  ```
- **`void{}` removed:** Use `{}` instead.
- **`i0` removed:** Replace with `u0`.
- **`std.lang.GlobalLinkage`:** `.internal` and `.link_once` removed (use `.weak` for `link_once`, or omit `@export` for `internal`).
- **New builtins:**
  - `@divCeil(numerator, denominator)` — integer division rounded toward positive infinity (replaces `std.math.divCeil(a, b) catch unreachable`).
  - `@SpirvType(comptime options: std.lang.Type.Spirv) type` — creates SPIR-V `.sampler`, `.image`, `.sampled_image`, `.runtime_array` types when targeting SPIR-V.

---

## 2. Standard Library Changes

### 2.1 `std.builtin` → `std.lang` and SoA `Type`

- `std.builtin` is deprecated in favor of `std.lang` (`std.lang.Type`, `std.lang.Endian`, `std.lang.LinkMode`, `std.lang.Optimize`, `std.lang.Signedness`, `std.lang.CallingConvention`, `std.lang.SourceLocation`, etc.).
- **Breaking:** `@typeInfo` struct, union, and enum info switched to **Struct-of-Arrays (SoA)** fields:

```zig
// 0.16 (compile error in 0.17)
// inline for (@typeInfo(S).@"struct".fields) |field| {
//     doSomething(field.name, field.type, @field(v, field.name));
// }

// 0.17
const info = @typeInfo(S).@"struct";
inline for (info.field_names, info.field_types) |field_name, field_type| {
    doSomething(field_name, field_type, @field(v, field_name));
}
```

SoA field names on `std.lang.Type`:

- `Struct`: `field_names: []const [:0]const u8`, `field_types: []const type`, `field_attrs: []const FieldAttributes`, `decl_names: []const [:0]const u8` (with `FieldAttributes.defaultValue(FieldType)`)
- `Union`: `field_names`, `field_types`, `field_attrs: []const FieldAttributes`, `decl_names`
- `Enum`: `tag_type`, `mode: Mode` (`.exhaustive` / `.nonexhaustive`), `field_names`, `field_values: []const comptime_int`, `decl_names`
- `Fn`: `attrs: Attributes`, `is_generic`, `return_type`, `param_types: []const ?type`, `param_attrs: []const ParamAttributes`
- `Pointer`: `size`, `attrs: Attributes`, `child`, `sentinel_ptr`

### 2.2 `std.lang.Optimize` and `@import("builtin")`

- `std.builtin.OptimizeMode` → `std.lang.Optimize` with lowercase enum tags (breaking when comparing with `==`/`!=`):
  - `.Debug` → `.debug`
  - `.ReleaseSafe` → `.safe`
  - `.ReleaseFast` → `.fast`
  - `.ReleaseSmall` → `.small`
- Prefer `std.lang.Optimize.runtimeSafety` over `std.debug.runtime_safety` (reflects caller's module mode rather than `std`).
- `@import("builtin")` top-level fields deprecated (removal in 0.18.0):
  - `builtin.cpu` → `builtin.target.cpu`
  - `builtin.os` → `builtin.target.os`
  - `builtin.abi` → `builtin.target.abi`
  - `builtin.object_format` → `builtin.target.ofmt`

### 2.3 Allocators: `SafeAllocator` & `BufferFirstAllocator`

- **`std.heap.DebugAllocator` and `std.heap.Check` deprecated → `std.heap.SafeAllocator`:**
  Thread-safe, does not reuse backing memory (until freed back), catches double-free, races, canary mismatches, and reports leak count from `deinit() usize`.

```zig
// 0.16 (deprecated in 0.17)
// var gpa: std.heap.DebugAllocator(.{}) = .init;
// defer _ = gpa.deinit();

// 0.17
var gpa: std.heap.SafeAllocator = .init(std.heap.page_allocator, .{});
defer _ = gpa.deinit(); // returns usize leak count
const allocator = gpa.allocator();
```

- **`std.heap.StackFallbackAllocator` & `std.heap.stackFallback` removed → `std.heap.BufferFirstAllocator`:**

```zig
// 0.16 (removed in 0.17)
// var stack = std.heap.stackFallback(1024, backing);
// const allocator = stack.get();

// 0.17
var stack_buf: [1024]u8 = undefined; // or [N]Item with @ptrCast(&stack_buf)
var stack: std.heap.BufferFirstAllocator = .init(&stack_buf, backing);
const allocator = stack.allocator();
```

- `std.heap.memory_pool.AlignedManaged` / `ExtraManaged` removed → use `Aligned` / `Extra`.

### 2.4 `mem.Allocator.print`, `ArrayList`, Formatting & Footguns

- **`std.fmt.allocPrint` / `allocPrintSentinel` moved to `Allocator`:**
  ```zig
  // 0.16: try std.fmt.allocPrint(arena, "{s}={d}", .{ x, y });
  // 0.17:
  const s = try arena.print("{s}={d}", .{ x, y });
  ```
- **Formatting specifiers:** `"{q}"` now passes valid UTF-8 unmangled; `"{qf}"` double-quote escapes the output of a type's `format()`.
- **`ArrayList`:**
  - `getLastOrNull()` → `last()` (`?T`)
  - `getLast()` → `last().?`
  - Added `lastPtr()` (`?*T`)
  - Pointer stability runtime checks added.
  - **Pitfall:** `list.toOwnedSlice(gpa)` transfers ownership of the slice and resets `list.items.len = 0` — always capture `const slice = try list.toOwnedSlice(gpa);` before passing `slice` onward (do not read `list.items` afterward).
- **SILENT FOOTGUN — `std.mem.containsAtLeastScalar` argument swap:**
  The argument order of `containsAtLeastScalar` changed (0.17.1 has no `containsAtLeastScalar2`). If `T` is an integer, **existing calls still compile with wrong semantics**:
  ```zig
  // 0.16: containsAtLeastScalar(u8, slice, min_count, elem)
  // 0.17: containsAtLeastScalar(u8, slice, elem, min_count)
  const ok = std.mem.containsAtLeastScalar(u8, "aa", 'a', 2);
  ```
- **`std.mem.eql` and `std.mem.findDiff`:** Disabled invalid same-slice short-circuit for floating-point slices so `NaN != NaN` behaves per IEEE 754.

### 2.5 `std.zon.parse`, `bit_set`, `Uri`, and Miscellaneous

- **`std.zon.parse` reworked** to options struct (allocates results + diagnostics into `arena`; `fromSliceAlloc` → `fromSlice`, `fromSlice` → `fromSliceNoAlloc`; added `updateFromSlice*`):
  ```zig
  var diag: std.zon.parse.Diagnostics = undefined;
  const result = std.zon.parse.fromSlice(MyZonType, .{
      .gpa = gpa,
      .arena = arena,
      .source = source,
      .diagnostics = &diag,
  }) catch |err| switch (err) {
      error.ParseZon => diag.fatal("input.zon"),
      error.OutOfMemory => |e| return e,
  };
  ```
- **`std.bit_set` renames & initializers:**
  - `IntegerBitSet` → `std.bit_set.Integer`
  - `ArrayBitSet` → `std.bit_set.Array`
  - `StaticBitSet` / `std.StaticBitset` → `std.bit_set.Static`
  - `DynamicBitSetUnmanaged` → `std.bit_set.Dynamic`
  - `DynamicBitSet` → `std.bit_set.DynamicManaged` (deprecated)
  - `.initEmpty()` / `.initFull()` removed on `bit_set.Integer`/`Array` and `std.enums.EnumSet` → use `.empty` / `.full`.
- **Decoupled `Uri` and `net.HostName`:** `uri.getHost(&buf)` → `std.Io.net.HostName.fromUri(uri, &buf)`; `Uri.getHostAlloc` removed.
- **Other stdlib renames/additions:**
  - `std.debug.SafetyLock`: added `lockShared()` / `unlockShared()`.
  - `std.ascii.indexOfIgnoreCase*` removed → `std.ascii.findIgnoreCase*`.
  - `std.mem.readPackedIntNative/Foreign`, `writePackedIntNative/Foreign` removed → `std.mem.readPackedInt`, `std.mem.writePackedInt`.
  - `std.meta.fieldInfo`, `fieldNames`, `fieldTypes` deprecated → use `@typeInfo`.
  - `std.DoublyLinkedList.pop` deprecated → `popLast`.
  - `std.gpu` renamed → `std.spirv`.
  - `std.meta.intToEnum` is `std.enums.fromInt`.

---

## 3. Build System Changes

### 3.1 `build.zig` Breaking Changes

- **`b.args` removed → `run_cmd.addPassthruArgs()`:**
  ```zig
  // 0.16 (compile error in 0.17)
  // if (b.args) |args| run_cmd.addArgs(args);

  // 0.17
  run_cmd.addPassthruArgs();
  ```
  Build scripts can no longer inspect passthrough CLI args at configure time, avoiding rebuilds when args change.
- **`b.build_root` → `b.root`** (changed from `Directory` to `Path`).
- **`Fmt` step paths take `[]const LazyPath` via `b.pathList`:**
  ```zig
  const fmt = b.addFmt(.{
      .paths = b.pathList(&.{ "src", "build.zig", "build.zig.zon" }),
      .exclude_paths = b.pathList(&.{"test/cases"}),
      .check = true,
  });
  ```
- **`Step.Options` path methods:** `addOptionPath` now requires a **file**; use `addOptionPathDirectory` for directories and `addOptionPathUntracked` to opt out of tracking.
- **`LazyPath`:** `getDisplayName` → `format` (`"{f}"`); `LazyPath.basename` removed (value not known until make phase).
- **`Run` step `*Arg` & `addPrefixed*Arg` deprecated → `*Arg2`:**
  `addArtifactArg2`, `addOutputFileArg2`, `addFileContentArg2`, `addOutputDirectoryArg2`, `addDirectoryArg2`, `addDepFileOutputArg2`, `addFileArg2` take an options struct (`.prefix`, `.suffix`, `.make_absolute`).
- **`ConfigHeader.Options`:** `include_guard_override` → `include_guard`.
- **`b.dependencyLazy`:** Returns `error{LazyDependencyNeeded}!*Dependency` so `build()` can use `try`.
- **Windows RC (`resinator`):** `Build.Module.addWin32ResourceFile` etc. deprecated → moving to external package `https://codeberg.org/ziglang/rc`.

### 3.2 Configurer/Maker Split, Cache Poisoning & Package Management

- **Configurer vs Maker split:** `zig build` splits configuration (`build.zig`) and graph execution (`maker`), skips `build.zig` re-execution when cached configuration is pure, and switches cache artifacts to binary format (`zig cache-cat` to inspect; `--print-configuration` prints configuration ZON).
- **Custom build runner override removed:** Replaced by Build Server Protocol (`zig build --listen=-`).
- **Configure cache poisoning:** Calling `b.findProgram` in configure logic poisons the configuration cache (`maker` deletes it). Prefer `b.findProgramLazy` (returns a `LazyPath`, runs as a make step without poisoning), or declare explicit inputs with:
  - `b.dependOnFileContents(lp)` / `b.dependOnFileMetadata(lp)`
  - `b.dependOnDirectoryContents(lp)` / `b.dependOnDirectoryMetadata(lp)`
  - CLI override: `--cache-poison=pure|poisoned|disallowed|ignored`
- **Package management moved into build system** (`zig build`, `zig fetch`, `zig init`, `zig libc`, `zig cache-cat`):
  - `--pkg-dir` (`zig build`/`zig fetch`) and `ZIG_LOCAL_PKG_DIR` override local package directory.
  - `zig fetch` writes to global cache only unless `--save` is passed (fixes `zig fetch .`).
  - `zig fmt --complexity` reports token & AST node counts.

---

## 4. Zig 0.17.1 Highlights

Zig **0.17.1** (2026-11-03) is a bug-fix release addressing 57+ issues reported against 0.17.0, focused on regressions and upgrade blockers:

- Toolchain: LLVM 22.1.8, musl 1.2.5, glibc 2.44, Linux 7.2 headers, macOS 27.0 headers.
- `SafeAllocator` self-deadlock on macOS arm64 fixed (`#37310`).
- Mach-O duplicate `LC_LOAD_DYLIB` emission for repeated `-framework`/`-l` flags fixed (`#37357`).
- AArch64 LLVM miscompilations fixed (`#37173` constant struct wide vectors, `#37215` `zig build` OutOfMemory).
- Build system fixes: `dependOnDirectoryContents` watch-mode tracking (`#37170`) and lazy artifact dependency resolution (`#37163`).

---

## Quick Upgrade Checklist

- [ ] Switch target toolchain to **Zig 0.17.1** (not 0.17.0)
- [ ] Run `zig fmt` to auto-upgrade `@intFromEnum`/`@enumFromInt` → `@backingInt`/`@fromBackingInt`
- [ ] Replace `@cImport` / `b.addTranslateC` with ZSF `translate-c` package (`zig fetch --save`)
- [ ] Refactor any `errdefer |err|` blocks into an inner function + `catch |err|`
- [ ] Replace `**` array multiplication with `@splat(...)`
- [ ] Replace `void{}` with `{}` and `i0` with `u0`
- [ ] Audit all `@bitCast` uses on arrays/vectors and replace `extern struct`/`extern union` `@bitCast` with `@ptrCast`
- [ ] Audit `@hasDecl` in same-file code (now `pub`-only)
- [ ] Update `@typeInfo(...).@"struct".fields` / `."union".fields` / `."enum".fields` to SoA (`field_names`, `field_types`, `field_attrs`, `field_values`)
- [ ] Replace `std.builtin.*` with `std.lang.*`, update `OptimizeMode` tags to `.debug`/`.safe`/`.fast`/`.small`, and `builtin.cpu/os/abi/object_format` to `builtin.target.*`
- [ ] Replace `DebugAllocator` → `SafeAllocator`, `StackFallbackAllocator`/`stackFallback` → `BufferFirstAllocator`, `std.fmt.allocPrint` → `allocator.print`
- [ ] Audit every `std.mem.containsAtLeastScalar` call for swapped `(element, minimum)` arguments
- [ ] Replace `list.getLast()`/`getLastOrNull()` with `list.last().?`/`list.last()`, and verify `toOwnedSlice` callers don't read `list.items` after
- [ ] Update `std.zon.parse` call sites to options struct (`{ .gpa = ..., .arena = ..., .source = ..., .diagnostics = ... }`)
- [ ] Update `std.bit_set.*` types and replace `.initEmpty()`/`.initFull()` with `.empty`/`.full`
- [ ] In `build.zig`: replace `if (b.args)` with `run_cmd.addPassthruArgs()`, `b.build_root` with `b.root`, `b.pathList` for `Fmt`, `*Arg2` on `Run`, and `findProgramLazy` where possible
