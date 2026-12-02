//! Root of dep_pkg
pub const sub = @import("sub");
pub const Answer = sub.Answer;
pub const Stack = sub.Stack;
pub const strings = @import("util/strings.zig");
/// Deprecated; use `Stack`.
pub const OldStack = sub.Stack;

pub const VariantTrue = Variant(true);
pub fn Variant(comptime yes: bool) type {
    if (yes) return struct {
        pub const is_true = 1;
    };
    return struct {
        pub const is_false = 2;
    };
}

pub const boolAlias = @import("shared").which;
pub const Public = @import("real.zig");
pub const Local = struct {
    pub const marker = 99;
};
pub const Quoted = struct {
    pub const @"one.two" = 99;
};
const shadow_data = @import("Local.zig");
/// 字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字字
pub const unicodeDoc = 17;
pub const cycles = @import("cycles.zig");
