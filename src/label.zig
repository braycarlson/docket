const std = @import("std");
const limits = @import("limits.zig");
const text = @import("text.zig");

const assert = std.debug.assert;

pub const Label = struct {
    hue: Hue,
    name: Name,

    pub const Hue = enum {
        blue,
        green,
        orange,
        pink,
        red,
        teal,
        violet,
        yellow,

        pub fn of_index(index: u32) Hue {
            const hues = std.enums.values(Hue);

            assert(hues.len == 8);
            assert(index < limits.label_count_max);

            return hues[index % hues.len];
        }
    };

    pub const Name = struct {
        bytes: [limits.label_name_length_max]u8,
        length: u8,

        pub fn parse(source: []const u8) ?Name {
            assert(source.len <= limits.text_bytes_max);
            assert(std.unicode.utf8ValidateSlice(source));

            if (!text.is_label_name(source)) return null;

            var result: Name = .{ .bytes = undefined, .length = @intCast(source.len) };

            @memcpy(result.bytes[0..source.len], source);

            assert(result.length > 0);
            assert(result.length <= limits.label_name_length_max);

            return result;
        }

        pub fn slice(name: *const Name) []const u8 {
            assert(name.length > 0);
            assert(name.length <= limits.label_name_length_max);

            return name.bytes[0..name.length];
        }

        pub fn eql(name: *const Name, other: []const u8) bool {
            assert(name.length > 0);
            assert(other.len <= limits.text_bytes_max);

            return std.mem.eql(u8, name.slice(), other);
        }
    };
};

test "a label name keeps lowercase letters, digits, and hyphens" {
    const name = Label.Name.parse("needs-triage") orelse return error.NameMissing;

    try std.testing.expectEqualStrings("needs-triage", name.slice());
    try std.testing.expectEqual(@as(?Label.Name, null), Label.Name.parse("Needs Triage"));
    try std.testing.expectEqual(Label.Hue.blue, Label.Hue.of_index(0));
    try std.testing.expectEqual(Label.Hue.blue, Label.Hue.of_index(8));
    try std.testing.expectEqual(Label.Hue.yellow, Label.Hue.of_index(7));
}
