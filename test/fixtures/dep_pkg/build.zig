const std = @import("std");

pub fn build(b: *std.Build) void {
    const sub_mod = b.createModule(.{
        .root_source_file = b.path("src/sub.zig"),
    });
    _ = b.addModule("dep_pkg", .{
        .root_source_file = b.path("src/root.zig"),
        .imports = &.{
            .{ .name = "shared", .module = b.createModule(.{ .root_source_file = b.path("src/shared.zig") }) },
            .{ .name = "sub", .module = sub_mod },
        },
    });
}
