const std = @import("std");
const IssueKey = @import("key.zig").IssueKey;
const Label = @import("label.zig").Label;
const ProjectKey = @import("key.zig").ProjectKey;

const assert = std.debug.assert;

pub const Change = struct {
    sequence: u64,
    subject: Subject,

    pub const Kind = enum {
        comment_added,
        issue_deleted,
        issue_saved,
        label_deleted,
        label_saved,
        project_deleted,
        project_saved,
    };

    pub const Subject = union(Kind) {
        comment_added: u32,
        issue_deleted: IssueKey,
        issue_saved: IssueKey,
        label_deleted: Label.Name,
        label_saved: Label.Name,
        project_deleted: ProjectKey,
        project_saved: ProjectKey,
    };
};

pub fn ChangesType(comptime capacity: u32) type {
    comptime assert(capacity > 0);
    comptime assert(std.math.isPowerOfTwo(capacity));

    return struct {
        entries: [capacity]Change,
        sequence: u64,
        count: u32,

        const Changes = @This();

        pub const capacity_max: u32 = capacity;

        pub const Window = struct {
            first: u64,
            last: u64,
        };

        pub fn init(changes: *Changes) void {
            changes.sequence = 0;
            changes.count = 0;

            assert(changes.oldest() == 1);
        }

        pub fn push(changes: *Changes, subject: Change.Subject) void {
            assert(changes.count <= capacity);
            assert(changes.sequence < std.math.maxInt(u64));

            changes.sequence += 1;

            changes.entries[position_of(changes.sequence)] = .{
                .sequence = changes.sequence,
                .subject = subject,
            };

            changes.count = @min(changes.count + 1, capacity);

            assert(changes.get(changes.sequence).sequence == changes.sequence);
        }

        pub fn get(changes: *const Changes, sequence: u64) *const Change {
            assert(sequence >= changes.oldest());
            assert(sequence <= changes.sequence);

            const change = &changes.entries[position_of(sequence)];

            assert(change.sequence == sequence);

            return change;
        }

        pub fn after(changes: *const Changes, cursor: u64) ?Window {
            assert(changes.count <= capacity);
            assert(changes.count <= changes.sequence);

            if (cursor > changes.sequence) return null;
            if (cursor + 1 < changes.oldest()) return null;

            const window: Window = .{ .first = cursor + 1, .last = changes.sequence };

            assert(window.first <= window.last + 1);

            return window;
        }

        fn oldest(changes: *const Changes) u64 {
            assert(changes.count <= capacity);
            assert(changes.count <= changes.sequence);

            return changes.sequence - changes.count + 1;
        }

        fn position_of(sequence: u64) u32 {
            assert(sequence > 0);

            const position: u32 = @intCast((sequence - 1) % capacity);

            assert(position < capacity);

            return position;
        }
    };
}

test "a window covers the changes after a cursor while they stay in the ring" {
    const Changes = ChangesType(4);

    var changes: Changes = undefined;

    changes.init();

    const project = ProjectKey.parse("WEB") orelse return error.KeyMissing;

    for (0..6) |_| changes.push(.{ .project_saved = project });

    try std.testing.expectEqual(@as(u64, 6), changes.sequence);
    try std.testing.expectEqual(@as(?Changes.Window, null), changes.after(1));
    try std.testing.expectEqual(@as(?Changes.Window, null), changes.after(7));
    try std.testing.expectEqual(Changes.Window{ .first = 3, .last = 6 }, changes.after(2).?);
    try std.testing.expectEqual(Changes.Window{ .first = 7, .last = 6 }, changes.after(6).?);
    try std.testing.expectEqual(@as(u64, 5), changes.get(5).sequence);
}
