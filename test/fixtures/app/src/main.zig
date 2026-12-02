const dep = @import("dep_pkg");
const helper = @import("helper");

pub fn main() void {
    _ = dep.strings.isEmpty("");
    _ = helper.x;
}
