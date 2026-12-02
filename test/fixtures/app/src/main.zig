const dep = @import("dep_pkg");
const helper = @import("helper");

pub fn main() void {
    _ = dep.strings.isEmpty("");
    _ = helper.x;
}

pub const trace = @import("build_options").tracing;
pub const cached_answer = @import("cachemod").answer;

comptime {
    if (!trace or cached_answer != 42 or dep.VariantTrue.is_true != 1 or @hasDecl(dep.VariantTrue, "is_false") or !@import("std").mem.eql(u8, dep.boolAlias, "DEPENDENCY")) @compileError("fixture assertion failed");
}
