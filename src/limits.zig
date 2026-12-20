const std = @import("std");

const assert = std.debug.assert;

pub const actor_bytes_max: u32 = 32;
pub const point_bytes_max: u32 = 4;
pub const comment_count_max: u32 = 100_000;
pub const comment_count_per_issue_max: u32 = 500;
pub const comment_length_max: u32 = 1000;
pub const comment_text_bytes_max: u32 = 32 * 1024 * 1024;
pub const description_length_max: u32 = 1000;
pub const estimate_minutes_max: u32 = 60_000;
pub const estimate_minutes_step: u32 = 15;
pub const event_count_max: u32 = 200_000;
pub const event_drop_divisor: u32 = 16;
pub const event_text_bytes_max: u32 = 32 * 1024 * 1024;
pub const input_length_max: u32 = 256;
pub const issue_blocker_count_max: u32 = 16;
pub const issue_count_max: u32 = 10_000;
pub const issue_key_bytes_max: u32 = 14;
pub const issue_label_count_max: u32 = 8;
pub const issue_number_max: u32 = 9_999_999;
pub const label_count_max: u32 = 64;
pub const label_name_length_max: u32 = 24;
pub const listener_count_max: u32 = 16;
pub const parent_depth_max: u32 = 8;
pub const phrase_count_max: u32 = 64;
pub const project_count_max: u32 = 64;
pub const project_key_length_max: u32 = 6;
pub const project_key_length_min: u32 = 2;
pub const project_name_length_max: u32 = 40;
pub const search_result_count_max: u32 = 50;
pub const text_bytes_max: u32 = 64 * 1024;
pub const title_length_max: u32 = 72;
pub const comment_bytes_max: u32 = comment_length_max * point_bytes_max;
pub const description_bytes_max: u32 = description_length_max * point_bytes_max;
pub const project_name_bytes_max: u32 = project_name_length_max * point_bytes_max;
pub const title_bytes_max: u32 = title_length_max * point_bytes_max;

comptime {
    assert(comment_count_per_issue_max <= comment_count_max);
    assert(comment_bytes_max <= text_bytes_max);
    assert(comment_bytes_max <= comment_text_bytes_max);
    assert(description_bytes_max <= text_bytes_max);
    assert(estimate_minutes_max % estimate_minutes_step == 0);
    assert(estimate_minutes_max <= std.math.maxInt(u16));
    assert(issue_count_max < std.math.maxInt(u16));
    assert(issue_number_max < std.math.maxInt(u32));
    assert(label_name_length_max <= input_length_max);
    assert(project_key_length_min <= project_key_length_max);
    assert(title_bytes_max <= input_length_max * point_bytes_max);
}

test "the limits match the frontend's limits.ts" {
    const source = try std.Io.Dir.cwd().readFileAlloc(
        std.testing.io,
        "web/src/domain/limits.ts",
        std.testing.allocator,
        .limited(16 * 1024),
    );

    defer std.testing.allocator.free(source);

    var lines = std.mem.splitScalar(u8, source, '\n');
    var matched: u32 = 0;

    for (0..source.len + 1) |_| {
        const line = lines.next() orelse break;
        if (line.len == 0) continue;

        try std.testing.expect(std.mem.startsWith(u8, line, "export const "));

        const declaration = line["export const ".len..];
        const equals = std.mem.find(u8, declaration, " = ") orelse return error.LineMalformed;
        const name = declaration[0..equals];
        const value = try std.fmt.parseInt(u64, declaration[equals + " = ".len ..], 0);

        try std.testing.expectEqual(limit_of(name) orelse return error.LimitMissing, value);

        matched += 1;
    }

    try std.testing.expect(matched >= 20);
}

fn limit_of(name: []const u8) ?u64 {
    assert(name.len > 0);
    assert(name.len <= input_length_max);

    const declarations = @typeInfo(@This()).@"struct".decl_names;

    inline for (declarations) |declaration| {
        const value = @field(@This(), declaration);

        if (@TypeOf(value) == u32) {
            var upper: [declaration.len]u8 = undefined;

            _ = std.ascii.upperString(&upper, declaration);

            if (std.mem.eql(u8, &upper, name)) return value;
        }
    }

    return null;
}
