//! zigdoc doc core: query glue over the upstream Autodoc walker.
//!
//! Built at runtime by the user's own `zig` against `<lib_dir>/docs/wasm/Walk.zig`
//! (unmodified), so the AST walker always matches the installed std. The host
//! (TypeScript) feeds source files on demand and renders the JSON we emit.
//!
//! Protocol: every `run` is a pure function of the files loaded so far. When a
//! query touches an `@import` that is not loaded yet, the run answers
//! `{"need":{...}}` instead of a result; the host loads those files (or marks
//! them unavailable) and calls `run` again. We never call back into the host
//! while holding `*File`/`*Decl`/`*Ast` pointers, because `add_file` grows the
//! arrays those pointers live in.

const std = @import("std");
const Ast = std.zig.Ast;
const Walk = @import("Walk");
const Decl = Walk.Decl;
const File = Walk.File;
const gpa = std.heap.wasm_allocator;
const Oom = error{OutOfMemory};

const js = struct {
    extern "js" fn log(level: u32, ptr: [*]const u8, len: usize) void;
};

pub const std_options: std.Options = .{ .logFn = logFn };

fn logFn(
    comptime level: std.log.Level,
    comptime scope: @EnumLiteral(),
    comptime format: []const u8,
    args: anytype,
) void {
    _ = scope;
    var buf: [512]u8 = undefined;
    const line = std.fmt.bufPrint(&buf, format, args) catch buf[0..];
    js.log(@intFromEnum(level), line.ptr, line.len);
}

// Index conversions live here: these builtins are the part of the language
// most likely to be renamed between Zig releases.
fn declFromInt(i: usize) Decl.Index {
    return @fromBackingInt(@as(u32, @intCast(i)));
}
fn declToInt(i: Decl.Index) u32 {
    return @backingInt(i);
}
fn fileFromInt(i: usize) File.Index {
    return @fromBackingInt(@as(u32, @intCast(i)));
}
fn fileToInt(i: File.Index) u32 {
    return @backingInt(i);
}

const max_alias_hops = 64;
const max_depth = 32;
const max_value_len = 100;

// ---------------------------------------------------------------- host API

var out: std.ArrayList(u8) = .empty;
var unavailable: std.StringHashMapUnmanaged(void) = .empty;
var line_tables: std.AutoHashMapUnmanaged(u32, []u32) = .empty;

export fn alloc(n: usize) [*]u8 {
    return (gpa.alloc(u8, n) catch @panic("OOM")).ptr;
}

export fn out_ptr() [*]const u8 {
    return out.items.ptr;
}

export fn out_len() usize {
    return out.items.len;
}

/// Adds a source file under its virtual path; returns its file index.
/// Adding a path twice returns the existing index.
export fn add_file(path_ptr: [*]const u8, path_len: usize, bytes_ptr: [*]u8, bytes_len: usize) i32 {
    const path_in = path_ptr[0..path_len];
    if (Walk.files.getIndex(path_in)) |existing| return @intCast(existing);
    const path = gpa.dupe(u8, path_in) catch return -1;
    const idx = Walk.add_file(path, bytes_ptr[0..bytes_len]) catch return -2;
    return @intCast(fileToInt(idx));
}

/// Registers a module name for `@import("<name>")`. First registration wins.
export fn register_module(name_ptr: [*]const u8, name_len: usize, file_index: u32) i32 {
    if (file_index >= Walk.files.entries.len) return -3;
    const name_in = name_ptr[0..name_len];
    if (Walk.modules.contains(name_in)) return 0;
    const name = gpa.dupe(u8, name_in) catch return -1;
    Walk.modules.put(gpa, name, fileFromInt(file_index)) catch return -2;
    return 0;
}

/// Marks a file path or module name the host cannot provide, so runs stop asking.
export fn mark_unavailable(ptr: [*]const u8, len: usize) void {
    const key = gpa.dupe(u8, ptr[0..len]) catch return;
    unavailable.put(gpa, key, {}) catch {};
}

/// op 0: show the symbol whose path segments are the lines of `arg`.
/// op 1: dump the public symbol index of every loaded file.
export fn run(op: u32, arg_ptr: [*]const u8, arg_len: usize) i32 {
    out.clearRetainingCapacity();
    var arena_state: std.heap.ArenaAllocator = .init(gpa);
    defer arena_state.deinit();
    var r: Run = .{ .arena = arena_state.allocator() };
    const arg = arg_ptr[0..arg_len];
    switch (op) {
        0 => r.show(arg) catch return -1,
        1 => r.index() catch return -1,
        else => return -4,
    }
    return 0;
}

// ---------------------------------------------------------------- JSON

const Json = struct {
    list: *std.ArrayList(u8),
    first: [64]bool = undefined,
    depth: usize = 0,
    after_key: bool = false,

    fn raw(j: *Json, bytes: []const u8) Oom!void {
        try j.list.appendSlice(gpa, bytes);
    }

    fn sep(j: *Json) Oom!void {
        if (j.after_key) {
            j.after_key = false;
            return;
        }
        if (j.depth == 0) return;
        if (!j.first[j.depth - 1]) try j.raw(",");
        j.first[j.depth - 1] = false;
    }

    fn open(j: *Json, c: []const u8) Oom!void {
        try j.sep();
        try j.raw(c);
        j.first[j.depth] = true;
        j.depth += 1;
    }

    fn close(j: *Json, c: []const u8) Oom!void {
        j.depth -= 1;
        try j.raw(c);
    }

    fn beginObject(j: *Json) Oom!void {
        try j.open("{");
    }
    fn endObject(j: *Json) Oom!void {
        try j.close("}");
    }
    fn beginArray(j: *Json) Oom!void {
        try j.open("[");
    }
    fn endArray(j: *Json) Oom!void {
        try j.close("]");
    }

    fn key(j: *Json, k: []const u8) Oom!void {
        try j.sep();
        try j.quoted(k);
        try j.raw(":");
        j.after_key = true;
    }

    fn string(j: *Json, s: []const u8) Oom!void {
        try j.sep();
        try j.quoted(s);
    }

    fn int(j: *Json, n: u64) Oom!void {
        try j.sep();
        var buf: [24]u8 = undefined;
        const s = std.fmt.bufPrint(&buf, "{d}", .{n}) catch unreachable;
        try j.raw(s);
    }

    fn boolean(j: *Json, b: bool) Oom!void {
        try j.sep();
        try j.raw(if (b) "true" else "false");
    }

    fn quoted(j: *Json, s: []const u8) Oom!void {
        try j.raw("\"");
        for (s) |c| switch (c) {
            '"' => try j.raw("\\\""),
            '\\' => try j.raw("\\\\"),
            '\n' => try j.raw("\\n"),
            '\r' => try j.raw("\\r"),
            '\t' => try j.raw("\\t"),
            0...8, 11, 12, 14...0x1f => {
                var buf: [6]u8 = undefined;
                const e = std.fmt.bufPrint(&buf, "\\u{x:0>4}", .{c}) catch unreachable;
                try j.raw(e);
            },
            else => try j.list.append(gpa, c),
        };
        try j.raw("\"");
    }

    fn field(j: *Json, k: []const u8, s: []const u8) Oom!void {
        try j.key(k);
        try j.string(s);
    }
};

// ---------------------------------------------------------------- run

const Container = struct {
    file: File.Index,
    node: Ast.Node.Index,
    /// The decl that owns this container (struct const, type function, file root).
    owner: Decl.Index,
};

/// What a decl denotes as a container: nothing, one container, or several
/// (a type function whose returns depend on its arguments).
const Containers = union(enum) {
    none,
    one: Container,
    many: []const Variant,
};

const Variant = struct {
    container: Container,
    /// The `return` expression that yields it.
    text: []const u8,
};

const Hop = struct {
    decl: Decl.Index,
    how: enum { alias, returns },
    text: []const u8,
};

const Run = struct {
    arena: std.mem.Allocator,
    need_files: std.ArrayList([]const u8) = .empty,
    need_modules: std.ArrayList([]const u8) = .empty,
    need_seen: std.StringHashMapUnmanaged(void) = .empty,
    visited: std.AutoHashMapUnmanaged(u32, void) = .empty,
    /// Set when an alias chain loops or categorization runs out of depth;
    /// upstream's own recursion would never return in those cases.
    cycle: ?Decl.Index = null,
    exhausted: bool = false,

    fn hasNeeds(r: *const Run) bool {
        return r.need_files.items.len + r.need_modules.items.len > 0;
    }

    fn needCount(r: *const Run) usize {
        return r.need_files.items.len + r.need_modules.items.len;
    }

    fn addNeed(r: *Run, item: []const u8, is_module: bool) Oom!void {
        if (unavailable.contains(item)) return;
        const gop = try r.need_seen.getOrPut(r.arena, item);
        if (gop.found_existing) return;
        const owned = try r.arena.dupe(u8, item);
        gop.key_ptr.* = owned;
        if (is_module) try r.need_modules.append(r.arena, owned) else try r.need_files.append(r.arena, owned);
    }

    // ------------------------------------------------ safe categorization
    //
    // Mirrors Walk.File.Index.categorize_* and Decl.get_child with a depth
    // budget. Upstream recurses through alias chains without a bound, so a
    // cycle (`const A = B; const B = A.x;`) would never return; the glue never
    // calls those upstream entry points directly.

    fn catDecl(r: *Run, d: Decl.Index, depth: u32) Walk.Category {
        const decl = d.get();
        return r.catDeclNode(decl.file, decl.ast_node, depth);
    }

    fn catDeclNode(r: *Run, file: File.Index, node: Ast.Node.Index, depth: u32) Walk.Category {
        if (depth > max_depth) return r.giveUp(node);
        const ast = file.get_ast();
        switch (ast.nodeTag(node)) {
            .root => return file.categorize_decl(node), // inspects root members only
            .global_var_decl, .local_var_decl, .simple_var_decl, .aligned_var_decl => {
                const vd = ast.fullVarDecl(node).?;
                if (ast.tokenTag(vd.ast.mut_token) == .keyword_var) return .{ .global_variable = node };
                const init_node = vd.ast.init_node.unwrap() orelse return .{ .global_const = node };
                return r.catExpr(file, init_node, depth + 1);
            },
            .fn_proto, .fn_proto_multi, .fn_proto_one, .fn_proto_simple, .fn_decl => {
                var buf: [1]Ast.Node.Index = undefined;
                const full = ast.fullFnProto(&buf, node).?;
                const rt = full.ast.return_type.unwrap() orelse return .{ .function = node };
                return switch (r.catExpr(file, rt, depth + 1)) {
                    .namespace, .container, .error_set, .type_type => .{ .type_function = node },
                    else => .{ .function = node },
                };
            },
            else => return .{ .global_const = node },
        }
    }

    fn giveUp(r: *Run, node: Ast.Node.Index) Walk.Category {
        r.exhausted = true;
        return .{ .global_const = node };
    }

    fn catExprDeep(r: *Run, file: File.Index, node: Ast.Node.Index, depth: u32) Walk.Category {
        return switch (r.catExpr(file, node, depth)) {
            .alias => |a| r.catDecl(a, depth + 1),
            else => |c| c,
        };
    }

    fn catExpr(r: *Run, file: File.Index, node: Ast.Node.Index, depth: u32) Walk.Category {
        if (depth > max_depth) return r.giveUp(node);
        const ast = file.get_ast();
        switch (ast.nodeTag(node)) {
            .identifier => {
                const tok = ast.nodeMainToken(node);
                const name = ast.tokenSlice(tok);
                if (std.mem.eql(u8, name, "type")) return .type_type;
                if (Walk.isPrimitiveNonType(name)) return .{ .primitive = node };
                if (std.zig.primitives.isPrimitive(name)) return .type;
                const decl_node = file.get().ident_decls.get(tok) orelse return .{ .global_const = node };
                if (file.get().node_decls.get(decl_node)) |d| return .{ .alias = d };
                return r.catDeclNode(file, decl_node, depth + 1);
            },
            .field_access => {
                const object_node, const field_tok = ast.nodeData(node).node_and_token;
                switch (r.catExpr(file, object_node, depth + 1)) {
                    .alias => |a| if (r.getChild(a, ast.tokenSlice(field_tok), depth + 1)) |child| {
                        return .{ .alias = child };
                    },
                    else => {},
                }
                return .{ .global_const = node };
            },
            .call_one, .call_one_comma, .call, .call_comma => {
                var buf: [1]Ast.Node.Index = undefined;
                const call = ast.fullCall(&buf, node).?;
                return switch (r.catExpr(file, call.ast.fn_expr, depth + 1)) {
                    .type_function => .type,
                    .alias => |a| r.catCallee(a, node, depth + 1),
                    else => .{ .global_const = node },
                };
            },
            .if_simple, .@"if" => {
                const full = ast.fullIf(node).?;
                const else_expr = full.ast.else_expr.unwrap() orelse return .{ .global_const = node };
                const t = r.catExprDeep(file, full.ast.then_expr, depth + 1);
                const e = r.catExprDeep(file, else_expr, depth + 1);
                if (t == .type_type and e == .type_type) return .type_type;
                if (t == .error_set and e == .error_set) return .{ .error_set = node };
                if (isTypeish(t) or isTypeish(e)) return .type;
                return .{ .global_const = node };
            },
            .@"switch", .switch_comma => {
                const full = ast.fullSwitch(node).?;
                if (full.ast.cases.len == 0) return .{ .global_const = node };
                var all_type_type = true;
                var all_error_set = true;
                var any_type = false;
                for (full.ast.cases) |case_node| {
                    const case = ast.fullSwitchCase(case_node).?;
                    switch (r.catExprDeep(file, case.ast.target_expr, depth + 1)) {
                        .type_type => {
                            any_type = true;
                            all_error_set = false;
                        },
                        .error_set => {
                            any_type = true;
                            all_type_type = false;
                        },
                        .type, .namespace, .container, .type_function => {
                            any_type = true;
                            all_error_set = false;
                            all_type_type = false;
                        },
                        else => {
                            all_error_set = false;
                            all_type_type = false;
                        },
                    }
                }
                if (all_type_type) return .type_type;
                if (all_error_set) return .{ .error_set = node };
                if (any_type) return .type;
                return .{ .global_const = node };
            },
            .builtin_call_two, .builtin_call_two_comma, .builtin_call, .builtin_call_comma => {
                const name = ast.tokenSlice(ast.nodeMainToken(node));
                if (std.mem.eql(u8, name, "@This")) {
                    if (file.get().node_decls.get(node)) |d| return .{ .alias = d };
                    return .{ .global_const = node };
                }
                if (!std.mem.eql(u8, name, "@import")) return .{ .global_const = node };
                const import_str = importString(r.arena, ast, node) orelse return .{ .global_const = node };
                if (Walk.modules.get(import_str)) |fi| return .{ .alias = fi.findRootDecl() };
                const resolved = std.fs.path.resolvePosix(r.arena, &.{ file.path(), "..", import_str }) catch
                    return .{ .global_const = node };
                if (Walk.files.getIndex(resolved)) |fi| return .{ .alias = fileFromInt(fi).findRootDecl() };
                return .{ .global_const = node };
            },
            // Tags whose upstream categorization does not recurse.
            else => return file.categorize_expr(node),
        }
    }

    fn catCallee(r: *Run, d: Decl.Index, call_node: Ast.Node.Index, depth: u32) Walk.Category {
        if (depth > max_depth) return r.giveUp(call_node);
        return switch (r.catDecl(d, depth + 1)) {
            .type_function => .type,
            .alias => |a| r.catCallee(a, call_node, depth + 1),
            else => .{ .global_const = call_node },
        };
    }

    /// Decl.get_child with a depth budget.
    fn getChild(r: *Run, d: Decl.Index, name: []const u8, depth: u32) ?Decl.Index {
        if (depth > max_depth) {
            r.exhausted = true;
            return null;
        }
        const decl = d.get();
        switch (r.catDecl(d, depth + 1)) {
            .alias => |a| return r.getChild(a, name, depth + 1),
            .namespace, .container => |node| {
                const file = decl.file.get();
                const scope = file.scopes.get(node) orelse return null;
                const child_node = scope.get_child(name) orelse return null;
                return file.node_decls.get(child_node);
            },
            .type_function => {
                for (Walk.decls.items, 0..) |*candidate, i| {
                    if (candidate.parent == d and std.mem.eql(u8, candidate.extra_info().name, name))
                        return declFromInt(i);
                }
                return null;
            },
            else => return null,
        }
    }

    // ------------------------------------------------ lazy import discovery

    fn needDecl(r: *Run, decl_idx: Decl.Index, depth: u32) Oom!void {
        if (depth > max_depth) return;
        const gop = try r.visited.getOrPut(r.arena, declToInt(decl_idx));
        if (gop.found_existing) return;
        const decl = decl_idx.get();
        const file = decl.file;
        const ast = file.get_ast();
        switch (ast.nodeTag(decl.ast_node)) {
            .global_var_decl, .local_var_decl, .simple_var_decl, .aligned_var_decl => {
                const vd = ast.fullVarDecl(decl.ast_node).?;
                if (vd.ast.init_node.unwrap()) |n| try r.needExpr(file, n, depth + 1);
            },
            .fn_proto, .fn_proto_multi, .fn_proto_one, .fn_proto_simple, .fn_decl => {
                var buf: [1]Ast.Node.Index = undefined;
                const full = ast.fullFnProto(&buf, decl.ast_node).?;
                if (full.ast.return_type.unwrap()) |rt| try r.needExpr(file, rt, depth + 1);
            },
            else => {},
        }
    }

    fn needExpr(r: *Run, file: File.Index, node: Ast.Node.Index, depth: u32) Oom!void {
        if (depth > max_depth) return;
        const ast = file.get_ast();
        switch (ast.nodeTag(node)) {
            .identifier => {
                const tok = ast.nodeMainToken(node);
                const decl_node = file.get().ident_decls.get(tok) orelse return;
                if (file.get().node_decls.get(decl_node)) |target| {
                    try r.needDecl(target, depth + 1);
                } else if (ast.fullVarDecl(decl_node)) |vd| {
                    if (vd.ast.init_node.unwrap()) |n| try r.needExpr(file, n, depth + 1);
                }
            },
            .field_access => {
                const object_node, const field_tok = ast.nodeData(node).node_and_token;
                const before = r.needCount();
                try r.needExpr(file, object_node, depth + 1);
                if (r.needCount() > before) return;
                switch (r.catExpr(file, object_node, depth + 1)) {
                    .alias => |aliasee| {
                        const base = try r.followAliases(aliasee, null);
                        if (r.needCount() > before) return;
                        const name = ast.tokenSlice(field_tok);
                        if (try r.childOfDecl(base.decl, name)) |child| try r.needDecl(child, depth + 1);
                    },
                    else => {},
                }
            },
            .builtin_call_two, .builtin_call_two_comma, .builtin_call, .builtin_call_comma => {
                if (!std.mem.eql(u8, ast.tokenSlice(ast.nodeMainToken(node)), "@import")) return;
                const import_str = importString(r.arena, ast, node) orelse return;
                if (Walk.modules.contains(import_str)) return;
                if (std.mem.endsWith(u8, import_str, ".zig")) {
                    const resolved = try std.fs.path.resolvePosix(r.arena, &.{ file.path(), "..", import_str });
                    if (!Walk.files.contains(resolved)) try r.addNeed(resolved, false);
                } else if (!std.mem.endsWith(u8, import_str, ".zon")) {
                    try r.addNeed(import_str, true);
                }
            },
            .call_one, .call_one_comma, .call, .call_comma => {
                var buf: [1]Ast.Node.Index = undefined;
                const full = ast.fullCall(&buf, node) orelse return;
                try r.needExpr(file, full.ast.fn_expr, depth + 1);
            },
            .if_simple, .@"if" => {
                const full = ast.fullIf(node) orelse return;
                try r.needExpr(file, full.ast.then_expr, depth + 1);
                if (full.ast.else_expr.unwrap()) |e| try r.needExpr(file, e, depth + 1);
            },
            .@"switch", .switch_comma => {
                const full = ast.fullSwitch(node) orelse return;
                for (full.ast.cases) |case_node| {
                    const case = ast.fullSwitchCase(case_node) orelse continue;
                    try r.needExpr(file, case.ast.target_expr, depth + 1);
                }
            },
            .grouped_expression => try r.needExpr(file, ast.nodeData(node).node_and_token[0], depth + 1),
            else => {},
        }
    }

    // ------------------------------------------------ resolution

    const Followed = struct { decl: Decl.Index, cyclic: bool };

    /// Follows alias hops; a revisited decl or more than `max_alias_hops`
    /// hops is reported as a cycle instead of looping.
    fn followAliases(r: *Run, start: Decl.Index, hops: ?*std.ArrayList(Hop)) Oom!Followed {
        var seen: std.AutoHashMapUnmanaged(u32, void) = .empty;
        var cur = start;
        var n: u32 = 0;
        while (true) : (n += 1) {
            if (n >= max_alias_hops or (try seen.getOrPut(r.arena, declToInt(cur))).found_existing)
                return .{ .decl = cur, .cyclic = true };
            try r.needDecl(cur, 0);
            switch (r.catDecl(cur, 0)) {
                .alias => |next| {
                    if (next == .none or declToInt(next) >= Walk.decls.items.len) break;
                    if (hops) |h| try h.append(r.arena, .{ .decl = cur, .how = .alias, .text = try r.valueText(cur) });
                    cur = next;
                },
                else => break,
            }
        }
        return .{ .decl = cur, .cyclic = false };
    }

    /// The container(s) a decl denotes: itself, the struct a type function
    /// returns, or the struct an alias/call chain ends at.
    fn containerOf(r: *Run, decl_idx: Decl.Index, hops: ?*std.ArrayList(Hop), depth: u32) Oom!Containers {
        if (depth > 16) return .none;
        const f = try r.followAliases(decl_idx, hops);
        if (f.cyclic) {
            if (r.cycle == null) r.cycle = decl_idx;
            return .none;
        }
        const d = f.decl;
        const decl = d.get();
        switch (r.catDecl(d, 0)) {
            .namespace, .container => |node| return .{ .one = .{ .file = decl.file, .node = node, .owner = d } },
            .type_function => {
                var returns: std.ArrayList(Ast.Node.Index) = .empty;
                try collectReturns(r.arena, decl.file.get_ast(), d, &returns);
                var variants: std.ArrayList(Variant) = .empty;
                var single_text: []const u8 = "";
                for (returns.items) |ret| {
                    if (r.callsSelf(decl.file, ret, d)) continue;
                    try r.needExpr(decl.file, ret, 0);
                    const text = try r.nodeText(decl.file, ret, 200);
                    switch (try r.containerOfExpr(decl.file, ret, d, null, depth + 1)) {
                        .none => {},
                        .one => |c| try addVariant(r.arena, &variants, .{ .container = c, .text = text }),
                        .many => |vs| for (vs) |v| try addVariant(r.arena, &variants, v),
                    }
                    single_text = text;
                }
                switch (variants.items.len) {
                    0 => return .none,
                    1 => {
                        if (hops) |h| try h.append(r.arena, .{ .decl = d, .how = .returns, .text = single_text });
                        // Re-run with hops so the chain behind a single call is recorded.
                        if (hops != null) for (returns.items) |ret| {
                            if (r.callsSelf(decl.file, ret, d)) continue;
                            return r.containerOfExpr(decl.file, ret, d, hops, depth + 1);
                        };
                        return .{ .one = variants.items[0].container };
                    },
                    else => return .{ .many = variants.items },
                }
            },
            .type => {
                const vn = decl.value_node() orelse return .none;
                try r.needExpr(decl.file, vn, 0);
                return r.containerOfExpr(decl.file, vn, d, hops, depth + 1);
            },
            else => return .none,
        }
    }

    /// True when `node` is a call back into type function `self` (as in
    /// `if (a == null) return Aligned(T, null);`), which adds no new shape.
    fn callsSelf(r: *Run, file: File.Index, node: Ast.Node.Index, self: Decl.Index) bool {
        const ast = file.get_ast();
        var buf: [1]Ast.Node.Index = undefined;
        const call = ast.fullCall(&buf, node) orelse return false;
        return switch (r.catExpr(file, call.ast.fn_expr, 0)) {
            .alias => |a| a == self,
            else => false,
        };
    }

    fn containerOfExpr(
        r: *Run,
        file: File.Index,
        node: Ast.Node.Index,
        owner: Decl.Index,
        hops: ?*std.ArrayList(Hop),
        depth: u32,
    ) Oom!Containers {
        if (depth > 16) return .none;
        const ast = file.get_ast();
        if (isContainerNode(ast, node)) return .{ .one = .{ .file = file, .node = node, .owner = owner } };
        switch (ast.nodeTag(node)) {
            .call_one, .call_one_comma, .call, .call_comma => {
                var buf: [1]Ast.Node.Index = undefined;
                const call = ast.fullCall(&buf, node).?;
                return switch (r.catExpr(file, call.ast.fn_expr, 0)) {
                    .alias => |callee| r.containerOf(callee, hops, depth + 1),
                    else => .none,
                };
            },
            .grouped_expression => return r.containerOfExpr(file, ast.nodeData(node).node_and_token[0], owner, hops, depth + 1),
            .identifier, .field_access => return switch (r.catExpr(file, node, 0)) {
                .alias => |a| r.containerOf(a, hops, depth + 1),
                .namespace, .container => |n| .{ .one = .{ .file = file, .node = n, .owner = owner } },
                else => .none,
            },
            else => return .none,
        }
    }

    fn childOfDecl(r: *Run, decl_idx: Decl.Index, name: []const u8) Oom!?Decl.Index {
        return switch (try r.containerOf(decl_idx, null, 0)) {
            .none => null,
            .one => |c| childOf(c, name),
            .many => |vs| for (vs) |v| {
                if (childOf(v.container, name)) |child| break child;
            } else null,
        };
    }

    /// The member `name` when every variant declares it with the same
    /// signature (`EnumIndexer` returns one of three structs that all have
    /// `indexOf(e: E) usize`); null when the answer depends on the branch.
    fn commonChild(r: *Run, vs: []const Variant, name: []const u8) Oom!?Decl.Index {
        var first: ?Decl.Index = null;
        var first_sig: []const u8 = "";
        for (vs) |v| {
            const child = childOf(v.container, name) orelse return null;
            const sig = try r.sigText(child);
            if (first == null) {
                first = child;
                first_sig = sig;
            } else if (!std.mem.eql(u8, sig, first_sig)) return null;
        }
        return first;
    }

    const Resolved = union(enum) {
        decl: Decl.Index,
        field: struct { container: Container, node: Ast.Node.Index },
        missing: struct { prefix: Decl.Index, at: usize, not_container: bool },
        ambiguous: struct { prefix: Decl.Index, at: usize, variants: []const Variant },
        cycle: struct { decl: Decl.Index, at: usize },
        no_module,
    };

    fn resolveFrom(r: *Run, start: Decl.Index, parts: []const []const u8, offset: usize) Oom!Resolved {
        var cur = start;
        for (parts, 0..) |part, i| {
            r.cycle = null;
            r.exhausted = false;
            const cs = try r.containerOf(cur, null, 0);
            if (r.cycle != null or r.exhausted) return .{ .cycle = .{ .decl = cur, .at = offset + i } };
            const c = switch (cs) {
                .none => return .{ .missing = .{ .prefix = cur, .at = offset + i, .not_container = true } },
                .many => |vs| {
                    if (try r.commonChild(vs, part)) |child| {
                        cur = child;
                        continue;
                    }
                    return .{ .ambiguous = .{ .prefix = cur, .at = offset + i, .variants = vs } };
                },
                .one => |c| c,
            };
            if (childOf(c, part)) |child| {
                cur = child;
                continue;
            }
            if (i + 1 == parts.len) {
                if (fieldNode(c, part)) |fnode| return .{ .field = .{ .container = c, .node = fnode } };
            }
            return .{ .missing = .{ .prefix = cur, .at = offset + i, .not_container = false } };
        }
        return .{ .decl = cur };
    }

    fn resolve(r: *Run, parts: []const []const u8) Oom!Resolved {
        const root_file = Walk.modules.get(parts[0]) orelse return .no_module;
        const first = try r.resolveFrom(root_file.findRootDecl(), parts[1..], 1);
        if (first != .missing or r.hasNeeds()) return first;

        // Path-prefix fallback: `std.a.b.C` may name `std/a/b.zig` even when
        // no public decl chain reaches that file.
        const base_dir = std.fs.path.dirnamePosix(root_file.path()) orelse "";
        var k: usize = parts.len - 1;
        while (k >= 1) : (k -= 1) {
            var path: std.ArrayList(u8) = .empty;
            try path.appendSlice(r.arena, base_dir);
            for (parts[1 .. k + 1]) |p| {
                if (path.items.len > 0) try path.append(r.arena, '/');
                // A directory like `25519` can only be spelled `@"25519"`.
                const plain = if (p.len >= 3 and std.mem.startsWith(u8, p, "@\"") and p[p.len - 1] == '"') p[2 .. p.len - 1] else p;
                try path.appendSlice(r.arena, plain);
            }
            try path.appendSlice(r.arena, ".zig");
            if (Walk.files.getIndex(path.items)) |fi| {
                const res = try r.resolveFrom(fileFromInt(fi).findRootDecl(), parts[k + 1 ..], k + 1);
                if (res != .missing) return res;
            } else {
                try r.addNeed(path.items, false);
            }
        }
        return first;
    }

    // ------------------------------------------------ op 0: show

    /// `query` is the symbol path with one segment per line, so quoted
    /// identifiers like `@"a.b"` survive.
    fn show(r: *Run, query: []const u8) Oom!void {
        var parts: std.ArrayList([]const u8) = .empty;
        var it = std.mem.splitScalar(u8, query, '\n');
        while (it.next()) |p| try parts.append(r.arena, p);
        var j: Json = .{ .list = &out };
        for (parts.items) |p| if (p.len == 0) {
            try j.beginObject();
            try j.field("status", "bad_query");
            return j.endObject();
        };

        var res = try r.resolve(parts.items);
        var hops: std.ArrayList(Hop) = .empty;
        var target: Decl.Index = .none;
        var containers: Containers = .none;
        if (res == .decl) {
            r.cycle = null;
            r.exhausted = false;
            const f = try r.followAliases(res.decl, &hops);
            target = f.decl;
            if (f.cyclic) {
                res = .{ .cycle = .{ .decl = res.decl, .at = parts.items.len } };
            } else {
                // Hops recorded by containerOf extend the alias hops already in `hops`.
                containers = try r.containerOf(target, &hops, 0);
                if (r.cycle != null or r.exhausted) res = .{ .cycle = .{ .decl = res.decl, .at = parts.items.len } };
                switch (containers) {
                    .one => |c| try r.needMembers(c),
                    else => {},
                }
            }
        }
        if (r.hasNeeds()) return r.emitNeeds(&j);

        try j.beginObject();
        switch (res) {
            .no_module => {
                try j.field("status", "no_module");
                try j.field("module", parts.items[0]);
            },
            .cycle => |cy| {
                try j.field("status", "cycle");
                try j.key("at");
                try j.int(cy.at);
                try j.key("decl");
                try r.emitDecl(&j, cy.decl, false);
                try j.key("chain");
                try j.beginArray();
                var seen: std.AutoHashMapUnmanaged(u32, void) = .empty;
                var cur = cy.decl;
                var n: u32 = 0;
                while (n < 8) : (n += 1) {
                    if ((try seen.getOrPut(r.arena, declToInt(cur))).found_existing) break;
                    try j.string(try r.sigText(cur));
                    switch (r.catDecl(cur, 0)) {
                        .alias => |next| cur = next,
                        else => break,
                    }
                }
                try j.endArray();
            },
            .missing => |m| {
                try j.field("status", "missing");
                try j.key("at");
                try j.int(m.at);
                try j.key("not_container");
                try j.boolean(m.not_container);
                try j.key("prefix");
                try r.emitDecl(&j, (try r.followAliases(m.prefix, null)).decl, false);
                switch (try r.containerOf(m.prefix, null, 0)) {
                    .one => |c| {
                        try j.key("members");
                        try j.beginArray();
                        try r.forEachMember(c, &j, emitMemberName);
                        try j.endArray();
                        try j.key("fields");
                        try j.beginArray();
                        try r.forEachField(c, &j, emitFieldName);
                        try j.endArray();
                    },
                    else => {},
                }
            },
            .ambiguous => |a| {
                try j.field("status", "ambiguous");
                try j.key("at");
                try j.int(a.at);
                try j.key("prefix");
                try r.emitDecl(&j, a.prefix, true);
                try j.key("variants");
                try r.emitVariants(&j, a.variants);
            },
            .field => |f| {
                try j.field("status", "field");
                try j.key("owner");
                try r.emitDecl(&j, f.container.owner, false);
                try j.key("field");
                try r.emitField(&j, f.container, f.node);
            },
            .decl => |d| {
                try j.field("status", "found");
                try j.key("decl");
                try r.emitDecl(&j, d, true);
                try j.key("hops");
                try j.beginArray();
                for (hops.items) |h| {
                    try j.beginObject();
                    try j.field("how", @tagName(h.how));
                    try j.field("text", h.text);
                    try j.field("sig", try r.sigText(h.decl));
                    try j.key("decl");
                    try r.emitDecl(&j, h.decl, false);
                    try j.endObject();
                }
                try j.endArray();
                if (target != d) {
                    try j.key("target");
                    try r.emitDecl(&j, target, true);
                }
                switch (containers) {
                    .none => {},
                    .one => |c| {
                        try j.key("container");
                        try r.emitContainer(&j, c);
                    },
                    .many => |vs| {
                        try j.key("variants");
                        try r.emitVariants(&j, vs);
                    },
                }
                const parent = d.get().parent;
                if (parent != .none) {
                    try j.key("parent");
                    try r.emitDecl(&j, parent, false);
                }
            },
        }
        try j.endObject();
    }

    fn emitVariants(r: *Run, j: *Json, vs: []const Variant) Oom!void {
        try j.beginArray();
        for (vs) |v| {
            const ast = v.container.file.get_ast();
            try j.beginObject();
            try j.field("text", v.text);
            try j.field("kind", containerKind(ast, v.container.node));
            try j.field("file", v.container.file.path());
            try j.key("line");
            try j.int(try lineOf(v.container.file, ast.firstToken(v.container.node)));
            try j.key("members");
            try j.beginArray();
            try r.forEachMember(v.container, j, emitMemberName);
            try r.forEachField(v.container, j, emitFieldName);
            try j.endArray();
            try j.endObject();
        }
        try j.endArray();
    }

    fn emitNeeds(r: *Run, j: *Json) Oom!void {
        try j.beginObject();
        try j.field("status", "need");
        try j.key("files");
        try r.emitNeedList(j, r.need_files.items);
        try j.key("modules");
        try r.emitNeedList(j, r.need_modules.items);
        try j.endObject();
    }

    fn emitNeedList(r: *Run, j: *Json, needs: []const []const u8) Oom!void {
        _ = r;
        try j.beginArray();
        for (needs) |n| try j.string(n);
        try j.endArray();
    }

    /// Loads what member categorization needs (aliases to other files).
    fn needMembers(r: *Run, c: Container) Oom!void {
        const ast = c.file.get_ast();
        var buf: [2]Ast.Node.Index = undefined;
        const cd = fullContainer(ast, c.node, &buf) orelse return;
        for (cd.ast.members) |m| {
            const d = c.file.get().node_decls.get(m) orelse continue;
            if (!d.get().is_pub()) continue;
            _ = try r.followAliases(d, null);
        }
    }

    fn forEachMember(r: *Run, c: Container, j: *Json, comptime f: fn (*Run, *Json, Decl.Index) Oom!void) Oom!void {
        const ast = c.file.get_ast();
        var buf: [2]Ast.Node.Index = undefined;
        const cd = fullContainer(ast, c.node, &buf) orelse return;
        for (cd.ast.members) |m| {
            const d = c.file.get().node_decls.get(m) orelse continue;
            if (!d.get().is_pub()) continue;
            try f(r, j, d);
        }
    }

    fn forEachField(r: *Run, c: Container, j: *Json, comptime f: fn (*Run, *Json, Container, Ast.Node.Index) Oom!void) Oom!void {
        const ast = c.file.get_ast();
        var buf: [2]Ast.Node.Index = undefined;
        const cd = fullContainer(ast, c.node, &buf) orelse return;
        for (cd.ast.members) |m| switch (ast.nodeTag(m)) {
            .container_field_init, .container_field_align, .container_field => try f(r, j, c, m),
            else => {},
        };
    }

    fn emitMemberName(r: *Run, j: *Json, d: Decl.Index) Oom!void {
        _ = r;
        try j.string(d.get().extra_info().name);
    }

    fn emitFieldName(r: *Run, j: *Json, c: Container, node: Ast.Node.Index) Oom!void {
        _ = r;
        const ast = c.file.get_ast();
        var cf = ast.fullContainerField(node).?;
        if (!isStructContainer(ast, c.node)) cf.convertToNonTupleLike(ast);
        if (cf.ast.tuple_like) return;
        try j.string(ast.tokenSlice(cf.ast.main_token));
    }

    fn emitContainer(r: *Run, j: *Json, c: Container) Oom!void {
        const ast = c.file.get_ast();
        try j.beginObject();
        try j.field("kind", containerKind(ast, c.node));
        try j.field("file", c.file.path());
        try j.key("line");
        try j.int(try lineOf(c.file, ast.firstToken(c.node)));
        try j.key("fields");
        try j.beginArray();
        try r.forEachField(c, j, emitFieldObj);
        try j.endArray();
        try j.key("members");
        try j.beginArray();
        try r.forEachMember(c, j, emitMemberObj);
        try j.endArray();
        try j.endObject();
    }

    fn emitFieldObj(r: *Run, j: *Json, c: Container, node: Ast.Node.Index) Oom!void {
        try r.emitField(j, c, node);
    }

    fn emitField(r: *Run, j: *Json, c: Container, node: Ast.Node.Index) Oom!void {
        const ast = c.file.get_ast();
        var cf = ast.fullContainerField(node).?;
        if (!isStructContainer(ast, c.node)) cf.convertToNonTupleLike(ast);
        try j.beginObject();
        if (!cf.ast.tuple_like) try j.field("name", ast.tokenSlice(cf.ast.main_token));
        if (cf.ast.type_expr.unwrap()) |t| try j.field("type", try r.nodeText(c.file, t, 0));
        if (cf.ast.value_expr.unwrap()) |v| try j.field("default", try r.nodeText(c.file, v, max_value_len));
        try j.key("line");
        try j.int(try lineOf(c.file, cf.firstToken()));
        const doc = try r.docText(ast, Decl.findFirstDocComment(ast, cf.firstToken()));
        if (doc.len > 0) try j.field("doc", doc);
        try j.endObject();
    }

    fn emitMemberObj(r: *Run, j: *Json, d: Decl.Index) Oom!void {
        try r.emitDecl(j, d, true);
    }

    /// `detail` adds doc, resolved category and doctest; plain emits identity only.
    fn emitDecl(r: *Run, j: *Json, d: Decl.Index, detail: bool) Oom!void {
        const decl = d.get();
        const ast = decl.file.get_ast();
        const info = decl.extra_info();
        try j.beginObject();
        try j.field("name", if (decl.parent == .none) std.fs.path.stem(decl.file.path()) else info.name);
        try j.field("fqn", try r.fqn(d));
        try j.field("file", decl.file.path());
        try j.key("line");
        try j.int(try lineOf(decl.file, ast.firstToken(decl.ast_node)));
        const cat = r.catDecl(d, 0);
        try j.field("cat", @tagName(cat));
        if (detail) {
            try j.field("sig", try r.sigText(d));
            if (info.first_doc_comment.unwrap()) |t| {
                const doc = try r.docText(ast, .fromToken(t));
                if (doc.len > 0) try j.field("doc", doc);
            }
            if (cat == .alias) {
                const f = try r.followAliases(d, null);
                const target = f.decl;
                if (f.cyclic) try j.field("alias_cycle", "true");
                try j.field("alias_cat", @tagName(r.catDecl(target, 0)));
                try j.field("alias_fqn", try r.fqn(target));
                try j.field("alias_sig", try r.sigText(target));
                if (target.get().extra_info().first_doc_comment.unwrap()) |t| {
                    const tast = target.get().file.get_ast();
                    const doc = try r.docText(tast, .fromToken(t));
                    if (doc.len > 0) try j.field("alias_doc", doc);
                }
            }
            if (selfKind(d)) |k| try j.field("self", k);
            if (try r.doctestText(d)) |t| try j.field("doctest", t);
        }
        try j.endObject();
    }

    // ------------------------------------------------ op 1: index

    fn index(r: *Run) Oom!void {
        var j: Json = .{ .list = &out };
        try j.beginObject();
        try j.key("files");
        try j.beginArray();
        for (Walk.files.keys()) |p| try j.string(p);
        try j.endArray();
        try j.key("decls");
        try j.beginArray();
        for (0..Walk.files.entries.len) |fi| {
            const file = fileFromInt(fi);
            const root = file.findRootDecl();
            const root_c: Container = .{ .file = file, .node = .root, .owner = root };
            const prefix = try r.fileFqn(file);
            try r.indexEntry(&j, root, prefix);
            try r.indexContainer(&j, root_c, prefix, 0);
        }
        try j.endArray();
        try j.endObject();
    }

    fn indexContainer(r: *Run, j: *Json, c: Container, prefix: []const u8, depth: u32) Oom!void {
        if (depth > 12) return;
        const ast = c.file.get_ast();
        var buf: [2]Ast.Node.Index = undefined;
        const cd = fullContainer(ast, c.node, &buf) orelse return;
        for (cd.ast.members) |m| {
            const d = c.file.get().node_decls.get(m) orelse continue;
            const decl = d.get();
            if (!decl.is_pub()) continue;
            const name = decl.extra_info().name;
            const child_fqn = try std.fmt.allocPrint(r.arena, "{s}.{s}", .{ prefix, name });
            try r.indexEntry(j, d, child_fqn);
            // Recurse only into containers defined right here, so every decl
            // is listed once under the path where it is declared.
            switch (r.catDecl(d, 0)) {
                .namespace, .container => |n| if (n != .root) {
                    try r.indexContainer(j, .{ .file = c.file, .node = n, .owner = d }, child_fqn, depth + 1);
                },
                .type_function => {
                    var returns: std.ArrayList(Ast.Node.Index) = .empty;
                    try collectReturns(r.arena, ast, d, &returns);
                    for (returns.items) |ret| if (isContainerNode(ast, ret)) {
                        try r.indexContainer(j, .{ .file = c.file, .node = ret, .owner = d }, child_fqn, depth + 1);
                    };
                },
                else => {},
            }
        }
    }

    fn indexEntry(r: *Run, j: *Json, d: Decl.Index, fqn_text: []const u8) Oom!void {
        const decl = d.get();
        const ast = decl.file.get_ast();
        try j.beginArray();
        try j.string(fqn_text);
        try j.string(@tagName(r.catDecl(d, 0)));
        try j.int(fileToInt(decl.file));
        try j.int(try lineOf(decl.file, ast.firstToken(decl.ast_node)));
        try j.string(utf8Prefix(try r.sigText(d), 160));
        const info = decl.extra_info();
        var first_line: []const u8 = "";
        if (info.first_doc_comment.unwrap()) |t| {
            const doc = try r.docText(ast, .fromToken(t));
            first_line = firstSentence(doc);
        }
        try j.string(first_line);
        try j.endArray();
    }

    // ------------------------------------------------ text helpers

    /// FQN by the path that declares it: file FQN plus enclosing decl names.
    fn fqn(r: *Run, d: Decl.Index) Oom![]const u8 {
        var names: std.ArrayList([]const u8) = .empty;
        var cur = d;
        while (cur != .none) {
            const decl = cur.get();
            if (decl.parent == .none) break;
            try names.append(r.arena, decl.extra_info().name);
            cur = decl.parent;
        }
        var buf: std.ArrayList(u8) = .empty;
        try buf.appendSlice(r.arena, try r.fileFqn(d.get().file));
        var i = names.items.len;
        while (i > 0) {
            i -= 1;
            try buf.append(r.arena, '.');
            try buf.appendSlice(r.arena, names.items[i]);
        }
        return buf.items;
    }

    /// Module name plus the file's path below the module root's directory.
    fn fileFqn(r: *Run, file: File.Index) Oom![]const u8 {
        const path = file.path();
        var best_name: ?[]const u8 = null;
        var best_dir_len: usize = 0;
        for (Walk.modules.keys(), Walk.modules.values()) |name, root| {
            if (root == file) return name;
            const dir = std.fs.path.dirnamePosix(root.path()) orelse "";
            const under = if (dir.len == 0) true else std.mem.startsWith(u8, path, dir) and path.len > dir.len and path[dir.len] == '/';
            if (!under) continue;
            if (best_name == null or dir.len > best_dir_len) {
                best_name = name;
                best_dir_len = dir.len;
            }
        }
        const name = best_name orelse return dotted(r.arena, path);
        var rel = path[if (best_dir_len == 0) 0 else best_dir_len + 1 ..];
        if (std.mem.endsWith(u8, rel, ".zig")) rel = rel[0 .. rel.len - 4];
        const tail = try dotted(r.arena, rel);
        return std.fmt.allocPrint(r.arena, "{s}.{s}", .{ name, tail });
    }

    fn sigText(r: *Run, d: Decl.Index) Oom![]const u8 {
        const decl = d.get();
        const ast = decl.file.get_ast();
        switch (ast.nodeTag(decl.ast_node)) {
            .root => return "",
            .fn_proto, .fn_proto_multi, .fn_proto_one, .fn_proto_simple => {
                return r.tokensText(ast, ast.nodeMainToken(decl.ast_node), ast.lastToken(decl.ast_node), 0);
            },
            .fn_decl => {
                const proto = ast.nodeData(decl.ast_node).node_and_node[0];
                return r.tokensText(ast, ast.nodeMainToken(proto), ast.lastToken(proto), 0);
            },
            .global_var_decl, .local_var_decl, .simple_var_decl, .aligned_var_decl => {
                const vd = ast.fullVarDecl(decl.ast_node).?;
                const head_end = if (vd.ast.type_node.unwrap()) |t| ast.lastToken(t) else vd.ast.mut_token + 1;
                const head = try r.tokensText(ast, vd.ast.mut_token, head_end, 0);
                const init_node = vd.ast.init_node.unwrap() orelse return head;
                if (isContainerNode(ast, init_node)) {
                    var buf: [2]Ast.Node.Index = undefined;
                    const cd = ast.fullContainerDecl(&buf, init_node).?;
                    // Everything before `{`: `extern struct`, `union(enum)`, `enum(u8)`.
                    var kw_end = cd.ast.main_token;
                    while (ast.tokenTag(kw_end + 1) != .l_brace) kw_end += 1;
                    const kw = try r.tokensText(ast, ast.firstToken(init_node), kw_end, 0);
                    return std.fmt.allocPrint(r.arena, "{s} = {s} {{ ... }}", .{ head, kw });
                }
                const value = try r.nodeText(decl.file, init_node, max_value_len);
                if (value.len == 0) return head;
                return std.fmt.allocPrint(r.arena, "{s} = {s}", .{ head, value });
            },
            else => return "",
        }
    }

    fn valueText(r: *Run, d: Decl.Index) Oom![]const u8 {
        const decl = d.get();
        const vn = decl.value_node() orelse return "";
        if (vn == decl.ast_node) return "";
        return r.nodeText(decl.file, vn, 200);
    }

    /// Source of `node` on one line; "" when longer than `limit` (0 = no limit).
    fn nodeText(r: *Run, file: File.Index, node: Ast.Node.Index, limit: usize) Oom![]const u8 {
        const ast = file.get_ast();
        return r.tokensText(ast, ast.firstToken(node), ast.lastToken(node), limit);
    }

    fn tokensText(r: *Run, ast: *const Ast, first: Ast.TokenIndex, last: Ast.TokenIndex, limit: usize) Oom![]const u8 {
        var buf: std.ArrayList(u8) = .empty;
        var prev_end: ?usize = null;
        var prev_tag: std.zig.Token.Tag = .invalid;
        var t = first;
        while (t <= last) : (t += 1) {
            const tag = ast.tokenTag(t);
            if (tag == .doc_comment or tag == .container_doc_comment) continue;
            const start = ast.tokenStart(t);
            const text = ast.tokenSlice(t);
            if (prev_end) |pe| {
                if (prev_tag == .comma and (tag == .r_paren or tag == .r_brace or tag == .r_bracket)) {
                    if (buf.items.len > 0 and buf.items[buf.items.len - 1] == ',') buf.items.len -= 1;
                }
                if (start > pe and !noSpaceAfter(prev_tag) and !noSpaceBefore(tag)) try buf.append(r.arena, ' ');
            }
            try buf.appendSlice(r.arena, text);
            if (limit != 0 and buf.items.len > limit) return "";
            prev_end = start + text.len;
            prev_tag = tag;
        }
        return buf.items;
    }

    /// Doc comment lines with the `///` and one following space removed.
    fn docText(r: *Run, ast: *const Ast, first_opt: Ast.OptionalTokenIndex) Oom![]const u8 {
        const first = first_opt.unwrap() orelse return "";
        var buf: std.ArrayList(u8) = .empty;
        var t = first;
        while (true) : (t += 1) {
            const tag = ast.tokenTag(t);
            if (tag != .doc_comment and tag != .container_doc_comment) break;
            var line = ast.tokenSlice(t)[3..];
            if (line.len > 0 and line[0] == ' ') line = line[1..];
            if (t != first) try buf.append(r.arena, '\n');
            try buf.appendSlice(r.arena, std.mem.trimEnd(u8, line, " \r"));
        }
        return std.mem.trim(u8, buf.items, "\n");
    }

    /// The `test <name> { ... }` beside a decl, as written.
    fn doctestText(r: *Run, d: Decl.Index) Oom!?[]const u8 {
        _ = r;
        const decl = d.get();
        if (decl.parent == .none) return null;
        const ast = decl.file.get_ast();
        const name = decl.extra_info().name;
        // The doctest sits in the container whose scope holds the decl.
        const scope_node = enclosingContainer(ast, decl.ast_node) orelse return null;
        var buf: [2]Ast.Node.Index = undefined;
        const cd = fullContainer(ast, scope_node, &buf) orelse return null;
        for (cd.ast.members) |m| {
            if (ast.nodeTag(m) != .test_decl) continue;
            const name_tok = ast.nodeData(m).opt_token_and_node[0].unwrap() orelse continue;
            if (ast.tokenTag(name_tok) != .identifier) continue;
            if (!std.mem.eql(u8, ast.tokenSlice(name_tok), name)) continue;
            const start = ast.tokenStart(ast.firstToken(m));
            const last = ast.lastToken(m);
            const end = ast.tokenStart(last) + ast.tokenSlice(last).len;
            return ast.source[start..end];
        }
        return null;
    }
};

// ---------------------------------------------------------------- pure helpers

fn isTypeish(c: Walk.Category) bool {
    return switch (c) {
        .type, .namespace, .container, .error_set, .type_function => true,
        else => false,
    };
}

/// The string literal of `@import("...")`, or null.
fn importString(arena: std.mem.Allocator, ast: *const Ast, node: Ast.Node.Index) ?[]const u8 {
    var buf: [2]Ast.Node.Index = undefined;
    const params = ast.builtinCallParams(&buf, node) orelse return null;
    if (params.len < 1 or ast.nodeTag(params[0]) != .string_literal) return null;
    const lit = ast.tokenSlice(ast.nodeMainToken(params[0]));
    return std.zig.string_literal.parseAlloc(arena, lit) catch null;
}

/// Every value a type function can return, in source order: `return`
/// statements anywhere in its body (not in nested functions or containers),
/// with `if`/`switch` return values split into their branches.
fn collectReturns(arena: std.mem.Allocator, ast: *const Ast, d: Decl.Index, list: *std.ArrayList(Ast.Node.Index)) Oom!void {
    const decl = d.get();
    if (ast.nodeTag(decl.ast_node) != .fn_decl) return;
    const body = ast.nodeData(decl.ast_node).node_and_node[1];
    const lo = ast.firstToken(body);
    const hi = ast.lastToken(body);
    var nested: std.ArrayList([2]Ast.TokenIndex) = .empty;
    var returns: std.ArrayList(Ast.Node.Index) = .empty;
    for (0..ast.nodes.len) |ni| {
        const n: Ast.Node.Index = @enumFromInt(ni);
        const tag = ast.nodeTag(n);
        if (tag != .fn_decl and tag != .@"return" and !isContainerNode(ast, n)) continue;
        const first = ast.firstToken(n);
        if (first <= lo or first > hi) continue;
        if (tag == .@"return") try returns.append(arena, n) else try nested.append(arena, .{ first, ast.lastToken(n) });
    }
    const Ctx = struct {
        ast: *const Ast,
        fn lessThan(ctx: @This(), a: Ast.Node.Index, b: Ast.Node.Index) bool {
            return ctx.ast.firstToken(a) < ctx.ast.firstToken(b);
        }
    };
    std.mem.sort(Ast.Node.Index, returns.items, Ctx{ .ast = ast }, Ctx.lessThan);
    outer: for (returns.items) |ret| {
        const t = ast.firstToken(ret);
        for (nested.items) |range| if (t > range[0] and t <= range[1]) continue :outer;
        const expr = ast.nodeData(ret).opt_node.unwrap() orelse continue;
        try splitBranches(arena, ast, expr, list, 0);
    }
}

fn splitBranches(arena: std.mem.Allocator, ast: *const Ast, node: Ast.Node.Index, list: *std.ArrayList(Ast.Node.Index), depth: u32) Oom!void {
    if (depth > 8) return list.append(arena, node);
    switch (ast.nodeTag(node)) {
        .if_simple, .@"if" => {
            const full = ast.fullIf(node).?;
            const else_expr = full.ast.else_expr.unwrap() orelse return list.append(arena, node);
            try splitBranches(arena, ast, full.ast.then_expr, list, depth + 1);
            try splitBranches(arena, ast, else_expr, list, depth + 1);
        },
        .@"switch", .switch_comma => {
            const full = ast.fullSwitch(node).?;
            for (full.ast.cases) |case_node| {
                const case = ast.fullSwitchCase(case_node).?;
                try splitBranches(arena, ast, case.ast.target_expr, list, depth + 1);
            }
        },
        .grouped_expression => try splitBranches(arena, ast, ast.nodeData(node).node_and_token[0], list, depth + 1),
        else => try list.append(arena, node),
    }
}

/// Adds a variant unless the same container is already listed.
fn addVariant(arena: std.mem.Allocator, list: *std.ArrayList(Variant), v: Variant) Oom!void {
    for (list.items) |existing| {
        if (existing.container.file == v.container.file and existing.container.node == v.container.node) return;
    }
    try list.append(arena, v);
}

/// The longest prefix of `s` of at most `max` bytes that ends on a UTF-8
/// code point boundary.
fn utf8Prefix(s: []const u8, max: usize) []const u8 {
    if (s.len <= max) return s;
    var end = max;
    while (end > 0 and (s[end] & 0xC0) == 0x80) end -= 1;
    return s[0..end];
}

/// Scopes key names by their source token, so `@"i386"` and `i386` differ;
/// try the other spelling too.
fn childOf(c: Container, name: []const u8) ?Decl.Index {
    const file = c.file.get();
    const scope = file.scopes.get(c.node) orelse return null;
    const child_node = scope.get_child(name) orelse other: {
        var buf: [256]u8 = undefined;
        const alt = if (name.len >= 3 and std.mem.startsWith(u8, name, "@\"") and name[name.len - 1] == '"')
            name[2 .. name.len - 1]
        else
            std.fmt.bufPrint(&buf, "@\"{s}\"", .{name}) catch return null;
        break :other scope.get_child(alt) orelse return null;
    };
    return file.node_decls.get(child_node);
}

fn fieldNode(c: Container, name: []const u8) ?Ast.Node.Index {
    const ast = c.file.get_ast();
    var buf: [2]Ast.Node.Index = undefined;
    const cd = fullContainer(ast, c.node, &buf) orelse return null;
    for (cd.ast.members) |m| switch (ast.nodeTag(m)) {
        .container_field_init, .container_field_align, .container_field => {
            var cf = ast.fullContainerField(m).?;
            if (!isStructContainer(ast, c.node)) cf.convertToNonTupleLike(ast);
            if (cf.ast.tuple_like) continue;
            if (std.mem.eql(u8, ast.tokenSlice(cf.ast.main_token), name)) return m;
        },
        else => {},
    };
    return null;
}

fn fullContainer(ast: *const Ast, node: Ast.Node.Index, buf: *[2]Ast.Node.Index) ?Ast.full.ContainerDecl {
    if (node == .root) return ast.containerDeclRoot();
    return ast.fullContainerDecl(buf, node);
}

fn isContainerNode(ast: *const Ast, node: Ast.Node.Index) bool {
    return switch (ast.nodeTag(node)) {
        .container_decl,
        .container_decl_trailing,
        .container_decl_arg,
        .container_decl_arg_trailing,
        .container_decl_two,
        .container_decl_two_trailing,
        .tagged_union,
        .tagged_union_trailing,
        .tagged_union_enum_tag,
        .tagged_union_enum_tag_trailing,
        .tagged_union_two,
        .tagged_union_two_trailing,
        => true,
        else => false,
    };
}

fn isStructContainer(ast: *const Ast, node: Ast.Node.Index) bool {
    if (node == .root) return true;
    var buf: [2]Ast.Node.Index = undefined;
    const cd = ast.fullContainerDecl(&buf, node) orelse return true;
    return ast.tokenTag(cd.ast.main_token) == .keyword_struct;
}

fn containerKind(ast: *const Ast, node: Ast.Node.Index) []const u8 {
    if (node == .root) return "struct";
    var buf: [2]Ast.Node.Index = undefined;
    const cd = ast.fullContainerDecl(&buf, node) orelse return "struct";
    return switch (ast.tokenTag(cd.ast.main_token)) {
        .keyword_enum => "enum",
        .keyword_union => "union",
        .keyword_opaque => "opaque",
        else => "struct",
    };
}

/// Smallest container node (or root) whose member list contains `member`.
fn enclosingContainer(ast: *const Ast, member: Ast.Node.Index) ?Ast.Node.Index {
    for (ast.rootDecls()) |m| if (m == member) return .root;
    const start = ast.tokenStart(ast.firstToken(member));
    var best: ?Ast.Node.Index = null;
    var best_len: usize = std.math.maxInt(usize);
    for (0..ast.nodes.len) |ni| {
        const n: Ast.Node.Index = @enumFromInt(ni);
        if (!isContainerNode(ast, n)) continue;
        const s = ast.tokenStart(ast.firstToken(n));
        const e = ast.tokenStart(ast.lastToken(n));
        if (start < s or start > e) continue;
        if (e - s >= best_len) continue;
        var buf: [2]Ast.Node.Index = undefined;
        const cd = ast.fullContainerDecl(&buf, n) orelse continue;
        for (cd.ast.members) |m| if (m == member) {
            best = n;
            best_len = e - s;
            break;
        };
    }
    return best;
}

/// How a function takes its receiver: "value" / "ptr" / "const_ptr" when
/// the first parameter is the enclosing type (`Self`, `@This()`, its name).
fn selfKind(d: Decl.Index) ?[]const u8 {
    const decl = d.get();
    const ast = decl.file.get_ast();
    var buf: [1]Ast.Node.Index = undefined;
    const proto = ast.fullFnProto(&buf, decl.ast_node) orelse return null;
    if (proto.ast.params.len == 0) return null;
    const p = proto.ast.params[0];
    var node = p;
    var kind: []const u8 = "value";
    switch (ast.nodeTag(node)) {
        .ptr_type_aligned, .ptr_type_sentinel, .ptr_type, .ptr_type_bit_range => {
            const full = ast.fullPtrType(node).?;
            kind = if (full.const_token != null) "const_ptr" else "ptr";
            node = full.ast.child_type;
        },
        else => {},
    }
    const text = switch (ast.nodeTag(node)) {
        .identifier => ast.tokenSlice(ast.nodeMainToken(node)),
        .builtin_call_two, .builtin_call_two_comma => ast.tokenSlice(ast.nodeMainToken(node)),
        else => return null,
    };
    if (std.mem.eql(u8, text, "@This") or std.mem.eql(u8, text, "Self")) return kind;
    if (decl.parent != .none) {
        const parent = decl.parent.get();
        if (parent.parent != .none and std.mem.eql(u8, text, parent.extra_info().name)) return kind;
        if (parent.parent == .none and std.mem.eql(u8, text, std.fs.path.stem(parent.file.path()))) return kind;
    }
    return null;
}

fn firstSentence(doc: []const u8) []const u8 {
    const para_end = std.mem.indexOf(u8, doc, "\n\n") orelse doc.len;
    const para = doc[0..para_end];
    var i: usize = 0;
    while (i < para.len) : (i += 1) {
        if (para[i] == '.' and (i + 1 == para.len or para[i + 1] == ' ' or para[i + 1] == '\n')) {
            return para[0 .. i + 1];
        }
    }
    return utf8Prefix(para, 200);
}

fn noSpaceAfter(tag: std.zig.Token.Tag) bool {
    return switch (tag) {
        .l_paren, .l_bracket, .period => true,
        else => false,
    };
}

fn noSpaceBefore(tag: std.zig.Token.Tag) bool {
    return switch (tag) {
        .r_paren, .r_bracket, .comma, .semicolon, .period_asterisk => true,
        else => false,
    };
}

fn dotted(arena: std.mem.Allocator, path: []const u8) Oom![]const u8 {
    const copy = try arena.dupe(u8, path);
    for (copy) |*b| if (b.* == '/') {
        b.* = '.';
    };
    return copy;
}

fn lineOf(file: File.Index, tok: Ast.TokenIndex) Oom!u64 {
    const ast = file.get_ast();
    const offset = ast.tokenStart(tok);
    const gop = try line_tables.getOrPut(gpa, fileToInt(file));
    if (!gop.found_existing) {
        var starts: std.ArrayList(u32) = .empty;
        try starts.append(gpa, 0);
        for (ast.source, 0..) |c, i| if (c == '\n') try starts.append(gpa, @intCast(i + 1));
        gop.value_ptr.* = try starts.toOwnedSlice(gpa);
    }
    const starts = gop.value_ptr.*;
    var lo: usize = 0;
    var hi: usize = starts.len;
    while (hi - lo > 1) {
        const mid = (lo + hi) / 2;
        if (starts[mid] <= offset) lo = mid else hi = mid;
    }
    return lo + 1;
}
