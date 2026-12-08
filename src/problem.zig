const std = @import("std");

const assert = std.debug.assert;

pub const Problem = struct {
    field: Field,
    length: u8,
    bytes: [bytes_max]u8,

    pub const Field = enum {
        blocked_by,
        comment,
        description,
        estimate,
        issue,
        label,
        labels,
        parent,
        project,
        project_key,
        project_name,
        title,
    };

    pub const bytes_max: u32 = 192;
    pub const parts_max: u32 = 8;

    pub fn init(field: Field, parts: []const []const u8) Problem {
        assert(parts.len > 0);
        assert(parts.len <= parts_max);

        var result: Problem = .{ .field = field, .length = 0, .bytes = undefined };

        for (parts) |part| {
            assert(result.length + part.len <= bytes_max);

            @memcpy(result.bytes[result.length..][0..part.len], part);
            result.length += @intCast(part.len);
        }

        assert(result.length > 0);
        assert(result.bytes[result.length - 1] == '.');

        return result;
    }

    pub fn message(problem: *const Problem) []const u8 {
        assert(problem.length > 0);
        assert(problem.length <= bytes_max);

        return problem.bytes[0..problem.length];
    }
};

pub const Decimal = struct {
    length: u8,
    bytes: [digits_max]u8,

    pub const digits_max: u32 = 20;

    pub fn init(value: u64) Decimal {
        assert(value > 0);
        var result: Decimal = .{ .length = 0, .bytes = undefined };

        const text = std.mem.print(&result.bytes, "{d}", .{value}) catch unreachable;

        result.length = @intCast(text.len);

        assert(result.length > 0);
        assert(result.length <= digits_max);

        return result;
    }

    pub fn slice(decimal: *const Decimal) []const u8 {
        assert(decimal.length > 0);
        assert(decimal.length <= digits_max);

        return decimal.bytes[0..decimal.length];
    }
};

test Problem {
    const problem = Problem.init(.title, &.{ "Title", " is empty." });

    try std.testing.expectEqualStrings("Title is empty.", problem.message());
    try std.testing.expectEqual(Problem.Field.title, problem.field);
}

test Decimal {
    const one = Decimal.init(1);
    const large = Decimal.init(std.math.maxInt(u64));

    try std.testing.expectEqualStrings("1", one.slice());
    try std.testing.expectEqualStrings("18446744073709551615", large.slice());
}
