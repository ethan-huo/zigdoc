//! Containers shared by dep_pkg.

const std = @import("std");

/// Answer struct
pub const Answer = struct {
    /// The value
    value: u32 = 42,
};

/// A growable LIFO stack of `T`. Initialize with `empty`; free with `deinit`.
pub fn Stack(comptime T: type) type {
    return struct {
        const Self = @This();

        /// Live elements, bottom first.
        items: []T = &.{},
        capacity: usize = 0,

        /// A stack with no elements.
        pub const empty: Self = .{};

        /// Push `item` on top. Allocates when full.
        pub fn push(self: *Self, gpa: std.mem.Allocator, item: T) !void {
            _ = self;
            _ = gpa;
            _ = item;
        }

        /// Remove and return the top element, or null when empty.
        pub fn pop(self: *Self) ?T {
            _ = self;
            return null;
        }

        /// Release all memory.
        pub fn deinit(self: *Self, gpa: std.mem.Allocator) void {
            _ = self;
            _ = gpa;
        }
    };
}

test Stack {
    var s: Stack(u8) = .empty;
    defer s.deinit(std.testing.allocator);
}
