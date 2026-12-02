//! Root of dep_pkg
pub const sub = @import("sub");
pub const Answer = sub.Answer;
pub const Stack = sub.Stack;
pub const strings = @import("util/strings.zig");
/// Deprecated; use `Stack`.
pub const OldStack = sub.Stack;
