const std = @import("std");
const fuzz = @import("testing/fuzz.zig");
const journal = @import("journal.zig");

const assert = std.debug.assert;
const body_bytes_max: u32 = 96;
const records_max: u32 = 24;
const record_full_bytes_max: u32 = body_bytes_max + journal.header_bytes + 1;
const bytes_max: u32 = records_max * record_full_bytes_max + garbage_bytes_max;
const garbage_bytes_max: u32 = 64;

const Damage = enum {
    flip,
    garbage,
    none,
    truncate,
};

const Case = struct {
    bytes: [bytes_max]u8,
    length: u32,
    ends: [records_max]u32,
    count: u32,
    damage_offset: ?u32,
};

pub fn run(campaign: *const fuzz.Campaign) !void {
    assert(campaign.events_max > 0);
    assert(records_max > 1);

    var prng = std.Random.DefaultPrng.init(campaign.seed);

    const random = prng.random();

    var window: [journal.record_bytes_max]u8 = undefined;
    var case: Case = undefined;

    for (0..campaign.events_max) |_| {
        case_build(random, &case);

        const damage = random.enumValue(Damage);

        damage_apply(random, &case, damage);
        try case_check(&case, &window);
    }
}

fn case_build(random: std.Random, case: *Case) void {
    assert(records_max > 0);
    assert(body_bytes_max > 2);

    case.length = 0;
    case.count = random.intRangeAtMost(u32, 1, records_max);
    case.damage_offset = null;

    var buffer: [body_bytes_max + journal.header_bytes + 1]u8 = undefined;

    for (0..case.count) |index| {
        const body_length = random.intRangeAtMost(u32, 1, body_bytes_max);
        const body = buffer[journal.header_bytes..][0..body_length];

        for (body) |*byte| byte.* = random.intRangeAtMost(u8, ' ', '~');

        const record = journal.record_seal(&buffer, body_length);

        @memcpy(case.bytes[case.length..][0..record.len], record);
        case.length += @intCast(record.len);
        case.ends[index] = case.length;
    }

    assert(case.length <= bytes_max - garbage_bytes_max);
}

fn damage_apply(random: std.Random, case: *Case, damage: Damage) void {
    assert(case.count > 0);
    assert(case.length > 0);

    switch (damage) {
        .none => {},
        .flip => {
            const offset = random.uintLessThan(u32, case.length);

            case.bytes[offset] ^= @as(u8, 1) << random.int(u3);
            case.damage_offset = offset;
        },
        .garbage => {
            const extra = random.intRangeAtMost(u32, 1, garbage_bytes_max);

            for (case.bytes[case.length..][0..extra]) |*byte| byte.* = random.int(u8);

            case.damage_offset = case.length;
            case.length += extra;
        },
        .truncate => {
            const length = random.uintLessThan(u32, case.length);

            case.damage_offset = length;
            case.length = length;
        },
    }
}

fn case_check(case: *const Case, window: *[journal.record_bytes_max]u8) !void {
    assert(case.count > 0);
    assert(case.length <= bytes_max);

    var source: std.Io.Reader = .fixed(case.bytes[0..case.length]);
    var limited = source.limited(.unlimited, window);
    var scanner: journal.Scanner = .init(&limited.interface);
    var returned: u32 = 0;

    for (0..records_max + garbage_bytes_max) |_| {
        const body = scanner.next() orelse break;

        try std.testing.expect(returned < case.count);

        const start = if (returned == 0) 0 else case.ends[returned - 1];
        const expected = case.bytes[start + journal.header_bytes .. case.ends[returned] - 1];

        try std.testing.expectEqualSlices(u8, expected, body);

        returned += 1;
    }

    const damage = case.damage_offset orelse {
        try std.testing.expectEqual(@as(?journal.Scanner.Failure, null), scanner.failure);
        try std.testing.expectEqual(case.count, returned);

        return;
    };

    try damage_check(case, &scanner, .{ .returned = returned, .damage = damage });
}

const Outcome = struct {
    returned: u32,
    damage: u32,
};

fn damage_check(case: *const Case, scanner: *const journal.Scanner, outcome: Outcome) !void {
    assert(case.count > 0);
    assert(outcome.damage <= case.length);

    const returned = outcome.returned;
    const damage = outcome.damage;

    var intact: u32 = 0;

    for (case.ends[0..case.count]) |end| {
        if (end <= damage) intact += 1;
    }

    if (scanner.failure) |failure| {
        try std.testing.expectEqual(journal.Scanner.Failure.corrupt, failure);
        try std.testing.expect(intact < case.count);

        return;
    }

    const end_expected: u64 = if (intact == 0) 0 else case.ends[intact - 1];

    try std.testing.expectEqual(intact, returned);
    try std.testing.expectEqual(end_expected, scanner.valid_end);
}

test "the scanner keeps every record before the damage and reports damage it cannot drop" {
    const campaign: fuzz.Campaign = .{ .events_max = 512, .seed = std.testing.random_seed };

    try run(&campaign);
}
