const std = @import("std");
const limits = @import("limits.zig");
const text_module = @import("text.zig");

const assert = std.debug.assert;

pub const Text = struct {
    bytes: [bytes_max]u8,
    length: u8,

    pub const bytes_max: u32 = 8;

    pub fn slice(text: *const Text) []const u8 {
        assert(text.length > 0);
        assert(text.length <= bytes_max);

        return text.bytes[0..text.length];
    }
};

const amount_digits_max: u32 = 5;
const fraction_digits_max: u32 = 2;
const minutes_per_hour: u32 = 60;
const preset_count: u32 = 8;

pub const presets: [preset_count]u16 = presets: {
    var result: [preset_count]u16 = undefined;

    for (&result, 0..) |*minutes, index| minutes.* = limits.estimate_minutes_step << index;

    break :presets result;
};

comptime {
    assert(minutes_per_hour % limits.estimate_minutes_step == 0);

    for (presets) |minutes| assert(is_valid(minutes));
}

pub fn is_valid(minutes: u64) bool {
    assert(limits.estimate_minutes_max % limits.estimate_minutes_step == 0);
    assert(limits.estimate_minutes_step > 0);

    if (minutes < limits.estimate_minutes_step) return false;
    if (minutes > limits.estimate_minutes_max) return false;

    return minutes % limits.estimate_minutes_step == 0;
}

pub fn is_valid_number(minutes: f64) bool {
    assert(!std.math.isNan(minutes));
    assert(limits.estimate_minutes_max < std.math.maxInt(u32));

    if (!std.math.isFinite(minutes)) return false;
    if (minutes < 0) return false;
    if (minutes > limits.estimate_minutes_max) return false;
    if (@floor(minutes) != minutes) return false;

    return is_valid(@intFromFloat(minutes));
}

pub fn format(minutes: u16) Text {
    assert(is_valid(minutes));
    assert(Text.bytes_max >= 7);

    var result: Text = .{ .bytes = undefined, .length = 0 };

    if (minutes < minutes_per_hour) {
        const written = std.mem.print(&result.bytes, "{d}m", .{minutes}) catch unreachable;

        result.length = @intCast(written.len);
        return result;
    }

    const hours = @divFloor(minutes, minutes_per_hour);
    const quarters = @divExact(minutes % minutes_per_hour, limits.estimate_minutes_step);
    const fractions = [_][]const u8{ "", ".25", ".5", ".75" };
    const fraction = fractions[quarters];
    const written = std.mem.print(&result.bytes, "{d}{s}h", .{ hours, fraction });

    result.length = @intCast((written catch unreachable).len);

    assert(result.length >= 2);

    return result;
}

pub fn parse(text: []const u8) ?u16 {
    assert(text.len <= limits.text_bytes_max);
    assert(std.unicode.utf8ValidateSlice(text));

    if (text.len > limits.input_length_max) return null;

    var reader: Reader = .{ .points = undefined, .count = 0, .index = 0 };

    reader.fill(text);

    const amount = reader.amount_hundredths() orelse return null;

    if (reader.peek()) |point| {
        if (text_module.is_space_point(point)) reader.index += 1;
    }

    var unit_minutes: u64 = minutes_per_hour;

    if (reader.peek()) |point| {
        unit_minutes = unit_of(point) orelse return null;
        reader.index += 1;
    }

    if (reader.index != reader.count) return null;

    const total = amount * unit_minutes;

    if (total % 100 != 0) return null;

    const minutes = @divExact(total, 100);

    if (!is_valid(minutes)) return null;

    const result: u16 = @intCast(minutes);

    assert(result >= limits.estimate_minutes_step);

    return result;
}

fn unit_of(point: u21) ?u64 {
    if (point == 'h') return minutes_per_hour;
    if (point == 'H') return minutes_per_hour;
    if (point == 'm') return 1;
    if (point == 'M') return 1;

    return null;
}

const Reader = struct {
    points: [limits.input_length_max]u21,
    count: u32,
    index: u32,

    fn fill(reader: *Reader, text: []const u8) void {
        assert(text.len <= limits.input_length_max);
        assert(reader.count == 0);

        var iterator = std.unicode.Utf8View.initUnchecked(text).iterator();

        for (0..text.len + 1) |_| {
            const point = iterator.nextCodepoint() orelse break;

            reader.points[reader.count] = point;
            reader.count += 1;
        }

        for (0..reader.count) |_| {
            if (reader.count == 0) break;
            if (!text_module.is_space_point(reader.points[reader.count - 1])) break;

            reader.count -= 1;
        }

        for (0..reader.count) |_| {
            if (reader.index == reader.count) break;
            if (!text_module.is_space_point(reader.points[reader.index])) break;

            reader.index += 1;
        }

        assert(reader.index <= reader.count);
    }

    fn peek(reader: *const Reader) ?u21 {
        assert(reader.index <= reader.count);
        assert(reader.count <= limits.input_length_max);

        if (reader.index == reader.count) return null;
        return reader.points[reader.index];
    }

    fn digits(reader: *Reader, count_max: u32) ?Digits {
        assert(count_max > 0);
        assert(reader.index <= reader.count);

        var result: Digits = .{ .count = 0, .value = 0 };

        for (0..count_max) |_| {
            const point = reader.peek() orelse break;
            if (point < '0') break;
            if (point > '9') break;

            result.value = result.value * 10 + (point - '0');
            result.count += 1;
            reader.index += 1;
        }

        if (result.count == 0) return null;

        assert(result.count <= count_max);

        return result;
    }

    fn amount_hundredths(reader: *Reader) ?u64 {
        assert(reader.index <= reader.count);
        assert(fraction_digits_max == 2);

        const whole = reader.digits(amount_digits_max) orelse return null;

        if (reader.peek()) |point| {
            if (point >= '0') {
                if (point <= '9') return null;
            }
        }

        var hundredths = whole.value * 100;

        if (reader.peek() == '.') {
            reader.index += 1;

            const fraction = reader.digits(fraction_digits_max) orelse return null;
            const scale: u64 = if (fraction.count == 1) 10 else 1;

            hundredths += fraction.value * scale;
        }

        assert(hundredths < 100_000 * 100);

        return hundredths;
    }
};

const Digits = struct {
    count: u32,
    value: u64,
};

test parse {
    const cases = [_]struct { text: []const u8, minutes: ?u16 }{
        .{ .text = "2", .minutes = 120 },
        .{ .text = "1.5h", .minutes = 90 },
        .{ .text = " 1.25 H ", .minutes = 75 },
        .{ .text = "90m", .minutes = 90 },
        .{ .text = "90\u{3000}m", .minutes = 90 },
        .{ .text = "0.25h", .minutes = 15 },
        .{ .text = "1000h", .minutes = 60_000 },
        .{ .text = "15.0m", .minutes = 15 },
        .{ .text = "1000.25h", .minutes = null },
        .{ .text = "1.1h", .minutes = null },
        .{ .text = "15.5m", .minutes = null },
        .{ .text = "10m", .minutes = null },
        .{ .text = "1.", .minutes = null },
        .{ .text = ".5h", .minutes = null },
        .{ .text = "123456", .minutes = null },
        .{ .text = "1.505h", .minutes = null },
        .{ .text = "1  h", .minutes = null },
        .{ .text = "soon", .minutes = null },
        .{ .text = "", .minutes = null },
        .{ .text = "2d", .minutes = null },
    };

    for (cases) |case| try std.testing.expectEqual(case.minutes, parse(case.text));
}

test format {
    const cases = [_]struct { minutes: u16, text: []const u8 }{
        .{ .minutes = 15, .text = "15m" },
        .{ .minutes = 45, .text = "45m" },
        .{ .minutes = 60, .text = "1h" },
        .{ .minutes = 75, .text = "1.25h" },
        .{ .minutes = 90, .text = "1.5h" },
        .{ .minutes = 105, .text = "1.75h" },
        .{ .minutes = 60_000, .text = "1000h" },
        .{ .minutes = 59_985, .text = "999.75h" },
    };

    for (cases) |case| {
        const text = format(case.minutes);

        try std.testing.expectEqualStrings(case.text, text.slice());
        try std.testing.expectEqual(@as(?u16, case.minutes), parse(text.slice()));
    }
}

test is_valid_number {
    try std.testing.expect(is_valid_number(15));
    try std.testing.expect(!is_valid_number(7.5));
    try std.testing.expect(!is_valid_number(-15));
    try std.testing.expect(!is_valid_number(std.math.inf(f64)));
    try std.testing.expect(!is_valid_number(60_015));
    try std.testing.expect(!is_valid_number(1e300));
}

test "every valid estimate survives a format and parse round trip" {
    var minutes: u32 = limits.estimate_minutes_step;

    for (0..limits.estimate_minutes_max) |_| {
        if (minutes > limits.estimate_minutes_max) break;

        const text = format(@intCast(minutes));

        try std.testing.expectEqual(@as(?u16, @intCast(minutes)), parse(text.slice()));

        minutes += limits.estimate_minutes_step;
    }

    try std.testing.expect(minutes > limits.estimate_minutes_max);
}
