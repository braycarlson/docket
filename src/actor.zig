const std = @import("std");
const limits = @import("limits.zig");

const assert = std.debug.assert;

pub const Actor = struct {
    bytes: [limits.actor_bytes_max]u8,
    length: u8,

    pub const self = Actor.of("you");
    pub const agent = Actor.of("agent");

    pub fn of(comptime text: []const u8) Actor {
        comptime assert(text.len > 0);
        comptime assert(text.len <= limits.actor_bytes_max);

        return comptime parse(text) orelse @compileError(text ++ " is not an actor name");
    }

    pub fn parse(text: []const u8) ?Actor {
        assert(text.len <= limits.text_bytes_max);
        assert(limits.actor_bytes_max > 0);

        if (text.len == 0) return null;
        if (text.len > limits.actor_bytes_max) return null;
        if (!std.ascii.isLower(text[0])) return null;

        for (text[1..]) |byte| {
            if (!is_name_byte(byte)) return null;
        }

        var result: Actor = .{ .bytes = undefined, .length = @intCast(text.len) };

        @memcpy(result.bytes[0..text.len], text);

        assert(result.length > 0);
        assert(std.mem.eql(u8, result.slice(), text));

        return result;
    }

    pub fn normalize(text: []const u8) Actor {
        assert(text.len <= limits.text_bytes_max);
        assert(limits.actor_bytes_max > 1);

        var result: Actor = .{ .bytes = undefined, .length = 0 };
        var dash_pending = false;

        for (text) |byte| {
            if (result.length == limits.actor_bytes_max) break;

            const lower = std.ascii.toLower(byte);

            if (!is_name_byte(lower)) {
                dash_pending = result.length > 0;

                continue;
            }

            if (lower == '-') {
                dash_pending = result.length > 0;

                continue;
            }

            if (result.length == 0) {
                if (!std.ascii.isLower(lower)) continue;
            }

            if (dash_pending) {
                if (result.length + 1 == limits.actor_bytes_max) break;

                result.bytes[result.length] = '-';
                result.length += 1;
                dash_pending = false;
            }

            result.bytes[result.length] = lower;
            result.length += 1;
        }

        if (result.length == 0) return agent;

        assert(parse(result.slice()) != null);

        return result;
    }

    pub fn slice(actor: *const Actor) []const u8 {
        assert(actor.length > 0);
        assert(actor.length <= limits.actor_bytes_max);

        return actor.bytes[0..actor.length];
    }
};

fn is_name_byte(byte: u8) bool {
    if (std.ascii.isLower(byte)) return true;
    if (std.ascii.isDigit(byte)) return true;

    return byte == '-';
}

test Actor {
    try std.testing.expectEqualStrings("you", Actor.self.slice());
    try std.testing.expectEqual(@as(?Actor, null), Actor.parse("Claude"));
    try std.testing.expectEqual(@as(?Actor, null), Actor.parse("-x"));
    try std.testing.expect(Actor.parse("claude-code") != null);
}

test "normalize turns a client name into an actor name" {
    const cases = [_]struct { name: []const u8, actor: []const u8 }{
        .{ .name = "claude-code", .actor = "claude-code" },
        .{ .name = "Claude Code", .actor = "claude-code" },
        .{ .name = "codex_mcp_client", .actor = "codex-mcp-client" },
        .{ .name = "  Cursor ", .actor = "cursor" },
        .{ .name = "9 lives", .actor = "lives" },
        .{ .name = "\u{1f916}", .actor = "agent" },
        .{ .name = "", .actor = "agent" },
        .{ .name = "a--b", .actor = "a-b" },
    };

    for (cases) |case| {
        const actor = Actor.normalize(case.name);

        try std.testing.expectEqualStrings(case.actor, actor.slice());
        try std.testing.expect(Actor.parse(actor.slice()) != null);
    }

    const long: [80]u8 = @splat('x');
    const clipped = Actor.normalize(&long);

    try std.testing.expectEqual(@as(u8, limits.actor_bytes_max), clipped.length);
}
