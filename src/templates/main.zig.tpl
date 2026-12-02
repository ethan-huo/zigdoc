//! Application entry point.

const std = @import("std");

pub fn main(init: std.process.Init) !void {
    var buf: [4096]u8 = undefined;
    var stdout: std.Io.File.Writer = .init(.stdout(), init.io, &buf);
    try stdout.interface.print("hello from {s}\n", .{"zig"});
    try stdout.interface.flush();
}

test "main compiles" {
    _ = main;
}
