//! zigdoc cfg core: reads the build graph `zig build --print-configuration-path`
//! leaves on disk and lists every module reachable from a compile step.
//!
//! Built at runtime by the user's own `zig`, so `std.Build.Configuration.load`
//! always matches the serializer that wrote the file. Output is JSON:
//!   {"roots":[{"name","module"}],
//!    "modules":[{"id","root":{...},"imports":[{"name","module"}]}]}
//! A generated root written by an Options step (`b.addOptions`) carries the
//! source the configure phase already knows in `contents`.
//! Path rules mirror lib/compiler/Maker.zig (packagePath / relativePath).

const std = @import("std");
const Configuration = std.Build.Configuration;
const gpa = std.heap.wasm_allocator;
const Oom = error{OutOfMemory};

var out: std.ArrayList(u8) = .empty;
var options_by_file: std.AutoHashMapUnmanaged(u32, Configuration.Step.Options) = .empty;

export fn alloc(n: usize) [*]u8 {
    return (gpa.alloc(u8, n) catch @panic("OOM")).ptr;
}

export fn out_ptr() [*]const u8 {
    return out.items.ptr;
}

export fn out_len() usize {
    return out.items.len;
}

export fn parse_config(ptr: [*]const u8, len: usize) i32 {
    out.clearRetainingCapacity();
    parse(ptr[0..len]) catch |err| return switch (err) {
        error.OutOfMemory => -1,
        else => -2,
    };
    return 0;
}

fn parse(bytes: []const u8) !void {
    var arena_state: std.heap.ArenaAllocator = .init(gpa);
    defer arena_state.deinit();
    const arena = arena_state.allocator();

    var reader: std.Io.Reader = .fixed(bytes);
    const c = try Configuration.load(arena, &reader);

    options_by_file = .empty;
    for (c.steps) |*step| {
        if (step.flags(&c).tag != .options) continue;
        const opts = step.extended.get(c.extra).options;
        try options_by_file.put(arena, @backingInt(opts.generated_file), opts);
    }

    var seen: std.AutoArrayHashMapUnmanaged(u32, void) = .empty;
    var queue: std.ArrayList(Configuration.Module.Index) = .empty;

    try raw("{\"roots\":[");
    var first = true;
    for (c.steps) |step| {
        if (step.flags(&c).tag != .compile) continue;
        const comp = step.extended.get(c.extra).compile;
        if (!first) try raw(",");
        first = false;
        try raw("{\"name\":");
        try quoted(comp.root_name.slice(&c));
        try raw(",\"module\":");
        try int(@backingInt(comp.root_module));
        try raw("}");
        try queue.append(arena, comp.root_module);
    }
    try raw("],\"modules\":[");

    first = true;
    while (queue.pop()) |mod_idx| {
        const gop = try seen.getOrPut(arena, @backingInt(mod_idx));
        if (gop.found_existing) continue;
        const mod = mod_idx.get(&c);
        if (!first) try raw(",");
        first = false;
        try raw("{\"id\":");
        try int(@backingInt(mod_idx));
        try raw(",\"root\":");
        try emitRoot(&c, mod);
        try raw(",\"imports\":[");
        const table = mod.import_table.get(&c);
        const names = table.imports.mal.items(.name);
        const mods = table.imports.mal.items(.module);
        for (names, mods, 0..) |name, target, i| {
            if (i > 0) try raw(",");
            try raw("{\"name\":");
            try quoted(name.slice(&c));
            try raw(",\"module\":");
            try int(@backingInt(target));
            try raw("}");
            try queue.append(arena, target);
        }
        try raw("]}");
    }
    try raw("]}");
}

fn emitRoot(c: *const Configuration, mod: Configuration.Module) Oom!void {
    const lp_idx = mod.root_source_file.unwrap() orelse return raw("null");
    switch (lp_idx.get(c)) {
        .source_path => |sp| {
            try raw("{\"kind\":\"source_path\",\"pkg_root\":");
            if (sp.owner.get(c)) |pkg| try quoted(pkg.root_path.slice(c)) else try raw("null");
            try raw(",\"sub_path\":");
            try quoted(sp.sub_path.slice(c));
            try raw("}");
        },
        .relative => |rel| {
            try raw("{\"kind\":\"relative\",\"base\":");
            try quoted(@tagName(rel.flags.base));
            try raw(",\"sub_path\":");
            try quoted(rel.sub_path.slice(c));
            try raw("}");
        },
        .generated => |g| {
            try raw("{\"kind\":\"generated\"");
            if (g.flags.up == 0 and g.sub_path.slice(c).len == 0) {
                if (options_by_file.get(@backingInt(g.index))) |opts| {
                    try raw(",\"step\":\"options\",\"contents\":");
                    try quoted(opts.contents.slice(c));
                    // File and directory options are appended by the make phase.
                    try raw(if (opts.files.slice.len + opts.directories.slice.len > 0) ",\"partial\":true" else ",\"partial\":false");
                }
            }
            try raw("}");
        },
    }
}

fn raw(bytes: []const u8) Oom!void {
    try out.appendSlice(gpa, bytes);
}

fn int(n: u32) Oom!void {
    var buf: [16]u8 = undefined;
    try raw(std.fmt.bufPrint(&buf, "{d}", .{n}) catch unreachable);
}

fn quoted(s: []const u8) Oom!void {
    try raw("\"");
    for (s) |ch| switch (ch) {
        '"' => try raw("\\\""),
        '\\' => try raw("\\\\"),
        0...0x1f => {
            var buf: [6]u8 = undefined;
            try raw(std.fmt.bufPrint(&buf, "\\u{x:0>4}", .{ch}) catch unreachable);
        },
        else => try out.append(gpa, ch),
    };
    try raw("\"");
}
