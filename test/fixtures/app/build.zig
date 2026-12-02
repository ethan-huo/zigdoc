const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    const dep = b.dependency("dep_pkg", .{});

    const helper_mod = b.createModule(.{
        .root_source_file = b.path("src/helper.zig"),
    });

    // An exported module not attached to any compile step
    _ = b.addModule("orphan_mod", .{
        .root_source_file = b.path("src/orphan.zig"),
    });

    const exe = b.addExecutable(.{
        .name = "app",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
            .imports = &.{
                .{ .name = "dep_pkg", .module = dep.module("dep_pkg") },
                .{ .name = "helper", .module = helper_mod },
            },
        }),
    });
    b.installArtifact(exe);
}
