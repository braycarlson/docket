const std = @import("std");

const assert = std.debug.assert;

pub const Campaign = struct {
    events_max: u32,
    seed: u64,
};

pub const Error = error{InvalidSeed};
pub const commit_hash_length: u8 = 40;
pub const events_max_default: u32 = 4096;
pub const events_max_smoke: u32 = 256;

comptime {
    assert(events_max_smoke >= 1);
    assert(events_max_smoke < events_max_default);
}

pub fn parse_seed(text: []const u8) Error!u64 {
    assert(text.len > 0);
    assert(text.len <= 64);

    if (text.len == commit_hash_length) {
        const value = std.fmt.parseUnsigned(u160, text, 16) catch return error.InvalidSeed;
        const seed: u64 = @truncate(value);

        assert(seed == value & std.math.maxInt(u64));

        return seed;
    }

    const result = std.fmt.parseUnsigned(u64, text, 10) catch return error.InvalidSeed;

    assert((result == 0) == (std.mem.findNone(u8, text, "0") == null));

    return result;
}

test parse_seed {
    try std.testing.expectEqual(@as(u64, 123), try parse_seed("123"));
    try std.testing.expectError(error.InvalidSeed, parse_seed("seed"));
    try std.testing.expect(try parse_seed("0123456789abcdef0123456789abcdef01234567") > 0);
}
