const std = @import("std");
const fuzz = @import("testing/fuzz.zig");
const http_fuzz = @import("http_fuzz.zig");
const journal_fuzz = @import("journal_fuzz.zig");
const tracker_fuzz = @import("tracker_fuzz.zig");

const assert = std.debug.assert;

const Fuzzer = enum {
    http,
    journal,
    smoke,
    tracker,
};

pub const Error = error{ArgumentsInvalid};

const arguments_max: u32 = 4;
const arguments_min: u32 = 2;
const seed_smoke: u64 = 123;
const usage_text = "usage: fuzz <http|journal|smoke|tracker> [seed] [events]\n";

comptime {
    assert(seed_smoke > 0);
    assert(arguments_min < arguments_max);
    assert(@typeInfo(Fuzzer).@"enum".field_names.len == 4);
}

pub fn main(init: std.process.Init.Minimal) !void {
    assert(init.args.vector.len < std.math.maxInt(u32));
    assert(usage_text.len > 0);

    const vector = init.args.vector;

    if (vector.len < arguments_min) return usage();
    if (vector.len > arguments_max) return usage();

    var arguments: [arguments_max][]const u8 = undefined;

    for (vector, 0..) |argument, index| {
        arguments[index] = std.mem.span(argument);

        if (arguments[index].len == 0) return usage();
    }

    const fuzzer = std.meta.stringToEnum(Fuzzer, arguments[1]) orelse return usage();

    if (fuzzer == .smoke) {
        if (vector.len > arguments_min) return usage();
        return smoke();
    }

    var threaded: std.Io.Threaded = .init_single_threaded;
    var seed_bytes: [8]u8 = undefined;

    threaded.io().random(&seed_bytes);

    const seed_random = std.mem.readInt(u64, &seed_bytes, .little);
    const seed_chosen: ?u64 = if (vector.len > 2) seed_parse(arguments[2]) else seed_random;
    const seed = seed_chosen orelse return usage();
    const events_default = fuzz.events_max_default;
    const events_chosen: ?u32 = if (vector.len > 3) events_parse(arguments[3]) else events_default;
    const events_max = events_chosen orelse return usage();
    const campaign: fuzz.Campaign = .{ .events_max = events_max, .seed = seed };

    std.debug.print("fuzz {t}: seed={d} events_max={d}\n", .{ fuzzer, seed, events_max });

    try fuzzer_run(fuzzer, &campaign);
}

fn smoke() !void {
    const campaign: fuzz.Campaign = .{ .events_max = fuzz.events_max_smoke, .seed = seed_smoke };

    assert(campaign.events_max > 0);
    assert(campaign.seed == seed_smoke);

    for (std.enums.values(Fuzzer)) |fuzzer| {
        if (fuzzer == .smoke) continue;

        std.debug.print("fuzz smoke {t}: seed={d} events_max={d}\n", .{
            fuzzer,
            seed_smoke,
            campaign.events_max,
        });

        try fuzzer_run(fuzzer, &campaign);
    }
}

fn fuzzer_run(fuzzer: Fuzzer, campaign: *const fuzz.Campaign) !void {
    assert(fuzzer != .smoke);
    assert(campaign.events_max > 0);

    switch (fuzzer) {
        .http => try http_fuzz.run(campaign),
        .journal => try journal_fuzz.run(campaign),
        .smoke => unreachable,
        .tracker => try tracker_fuzz.run(campaign),
    }
}

fn usage() Error {
    assert(usage_text.len > 0);
    assert(usage_text[usage_text.len - 1] == '\n');

    std.debug.print("{s}", .{usage_text});

    return error.ArgumentsInvalid;
}

fn seed_parse(text: []const u8) ?u64 {
    assert(text.len > 0);
    assert(text.len <= 64);

    return fuzz.parse_seed(text) catch |err| switch (err) {
        error.InvalidSeed => null,
    };
}

fn events_parse(text: []const u8) ?u32 {
    assert(text.len > 0);
    assert(text.len <= 64);

    const result = std.fmt.parseUnsigned(u32, text, 10) catch |err| switch (err) {
        error.InvalidCharacter, error.Overflow => return null,
    };

    if (result == 0) return null;
    return result;
}

test "usage names every fuzzer" {
    for (std.enums.values(Fuzzer)) |fuzzer| {
        try std.testing.expect(std.mem.find(u8, usage_text, @tagName(fuzzer)) != null);
    }

    try std.testing.expect(std.mem.endsWith(u8, usage_text, "> [seed] [events]\n"));
}
