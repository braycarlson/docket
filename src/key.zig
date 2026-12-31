const std = @import("std");
const limits = @import("limits.zig");

const assert = std.debug.assert;

pub const ProjectKey = struct {
    bytes: [limits.project_key_length_max]u8,
    length: u8,

    pub fn parse(text: []const u8) ?ProjectKey {
        assert(text.len <= limits.text_bytes_max);
        assert(limits.project_key_length_min > 1);

        if (text.len < limits.project_key_length_min) return null;
        if (text.len > limits.project_key_length_max) return null;
        if (!std.ascii.isUpper(text[0])) return null;

        for (text[1..]) |byte| {
            if (!is_key_byte(byte)) return null;
        }

        var result: ProjectKey = .{ .bytes = undefined, .length = @intCast(text.len) };

        @memcpy(result.bytes[0..text.len], text);

        assert(result.length >= limits.project_key_length_min);
        assert(std.mem.eql(u8, result.slice(), text));

        return result;
    }

    pub fn slice(key: *const ProjectKey) []const u8 {
        assert(key.length >= limits.project_key_length_min);
        assert(key.length <= limits.project_key_length_max);

        return key.bytes[0..key.length];
    }

    pub fn eql(key: *const ProjectKey, other: []const u8) bool {
        assert(key.length > 0);
        assert(other.len <= limits.text_bytes_max);

        return std.mem.eql(u8, key.slice(), other);
    }
};

pub const IssueKey = struct {
    bytes: [limits.issue_key_bytes_max]u8,
    length: u8,

    const number_digits_max: u32 = 7;

    comptime {
        assert(limits.project_key_length_max + 1 + number_digits_max == limits.issue_key_bytes_max);
        assert(std.math.pow(u64, 10, number_digits_max) > limits.issue_number_max);
    }

    pub fn init(project_key: *const ProjectKey, issue_number: u32) IssueKey {
        assert(issue_number >= 1);
        assert(issue_number <= limits.issue_number_max);

        var result: IssueKey = .{ .bytes = undefined, .length = 0 };

        const text = std.mem.print(
            &result.bytes,
            "{s}-{d}",
            .{ project_key.slice(), issue_number },
        );

        result.length = @intCast((text catch unreachable).len);

        assert(result.number() == issue_number);
        assert(result.project().eql(project_key.slice()));

        return result;
    }

    pub fn parse(text: []const u8) ?IssueKey {
        assert(text.len <= limits.text_bytes_max);
        assert(number_digits_max > 0);

        if (text.len > limits.issue_key_bytes_max) return null;

        const dash = std.mem.findScalar(u8, text, '-') orelse return null;

        _ = ProjectKey.parse(text[0..dash]) orelse return null;

        const digits = text[dash + 1 ..];

        if (digits.len == 0) return null;
        if (digits.len > number_digits_max) return null;
        if (digits[0] == '0') return null;

        for (digits) |byte| {
            if (!std.ascii.isDigit(byte)) return null;
        }

        var result: IssueKey = .{ .bytes = undefined, .length = @intCast(text.len) };

        @memcpy(result.bytes[0..text.len], text);

        assert(result.number() >= 1);
        assert(std.mem.eql(u8, result.slice(), text));

        return result;
    }

    pub fn slice(key: *const IssueKey) []const u8 {
        assert(key.length > limits.project_key_length_min);
        assert(key.length <= limits.issue_key_bytes_max);

        return key.bytes[0..key.length];
    }

    pub fn eql(key: *const IssueKey, other: []const u8) bool {
        assert(key.length > 0);
        assert(other.len <= limits.text_bytes_max);

        return std.mem.eql(u8, key.slice(), other);
    }

    pub fn number(key: *const IssueKey) u32 {
        const text = key.slice();
        const dash = std.mem.findScalar(u8, text, '-') orelse unreachable;
        const result = std.fmt.parseInt(u32, text[dash + 1 ..], 10) catch unreachable;

        assert(result >= 1);
        assert(result <= limits.issue_number_max);

        return result;
    }

    pub fn project(key: *const IssueKey) ProjectKey {
        const text = key.slice();
        const dash = std.mem.findScalar(u8, text, '-') orelse unreachable;
        const result = ProjectKey.parse(text[0..dash]) orelse unreachable;

        assert(result.length == dash);
        assert(result.length >= limits.project_key_length_min);

        return result;
    }
};

fn is_key_byte(byte: u8) bool {
    if (std.ascii.isUpper(byte)) return true;
    return std.ascii.isDigit(byte);
}

test ProjectKey {
    const key = ProjectKey.parse("WEB") orelse return error.KeyMissing;

    try std.testing.expectEqualStrings("WEB", key.slice());

    const refused = [_][]const u8{ "", "W", "web", "1WEB", "WEBSITE", "WE-B", "WÉB" };

    for (refused) |text| try std.testing.expectEqual(
        @as(?ProjectKey, null),
        ProjectKey.parse(text),
    );

    try std.testing.expect(ProjectKey.parse("A1") != null);
    try std.testing.expect(ProjectKey.parse("ABCDEF") != null);
}

test IssueKey {
    const project = ProjectKey.parse("API") orelse return error.KeyMissing;
    const key = IssueKey.init(&project, 9_999_999);

    try std.testing.expectEqualStrings("API-9999999", key.slice());
    try std.testing.expectEqual(@as(u32, 9_999_999), key.number());
    try std.testing.expect(key.project().eql(project.slice()));

    const parsed = IssueKey.parse("WEB-31") orelse return error.KeyMissing;

    try std.testing.expectEqual(@as(u32, 31), parsed.number());

    const refused = [_][]const u8{
        "WEB-0",
        "WEB-01",
        "WEB-",
        "WEB",
        "web-1",
        "WEB-12345678",
        "W-1",
    };

    for (refused) |text| try std.testing.expectEqual(@as(?IssueKey, null), IssueKey.parse(text));
}
