//! Alias chains that never end. Zig rejects them only when analyzed, and
//! nothing analyzes them here; zigdoc must answer instead of hanging.

pub const CycA = CycB;
pub const CycB = CycA;
pub const CycUse = CycA.member;
pub const CycSelf = CycSelf.x;
pub const Loop = struct {
    pub const Again = Loop.Again;
};
pub fn CycCall() type {
    return CycCall2();
}
pub fn CycCall2() type {
    return CycCall();
}
pub const CycInst = CycCall();
