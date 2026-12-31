const std = @import("std");
const bounded = @import("bounded");
const Actor = @import("actor.zig").Actor;
const Issue = @import("issue.zig").Issue;
const limits = @import("limits.zig");

const assert = std.debug.assert;
const Slot = Issue.Slot;

pub const Capacity = struct {
    comment_count_max: u32,
    comment_text_bytes_max: u32,
    event_count_max: u32,
    issue_count_max: u32,
};

pub const Comment = struct {
    actor: Actor,
    body: Span,
    created_ms: u64,
    issue: Slot,
    sequence: u32,

    pub const Draft = struct {
        actor: Actor,
        body: []const u8,
        created_ms: u64,
        issue: Slot,
    };
};

pub const Event = struct {
    actor: Actor,
    at_ms: u64,
    issue: Slot,
    kind: Kind,
    sequence: u32,
    value_new: Span,
    value_old: Span,

    pub const Kind = enum {
        blocked_by,
        comment,
        created,
        description,
        estimate,
        labels,
        parent,
        priority,
        status,
        title,
    };

    pub const Draft = struct {
        actor: Actor,
        at_ms: u64,
        issue: Slot,
        kind: Kind,
        value_new: []const u8,
        value_old: []const u8,
    };
};

pub const Span = struct {
    offset: u32,
    length: u32,
};

pub const event_value_bytes_max: u32 = limits.title_bytes_max;

pub fn HistoryType(comptime capacity: Capacity) type {
    comptime assert(capacity.comment_count_max > 0);
    comptime assert(capacity.event_count_max >= limits.event_drop_divisor);

    return struct {
        comments: Comments,
        comment_text: CommentText,
        comment_sequence: u32,
        events: Events,
        event_text: EventText,
        event_sequence: u32,

        const History = @This();
        const Comments = bounded.ArrayType(Comment, capacity.comment_count_max);
        const CommentText = bounded.BufferType(capacity.comment_text_bytes_max);
        const Events = bounded.ArrayType(Event, capacity.event_count_max);
        const EventText = bounded.BufferType(event_text_bytes_max);
        const event_drop_divisor: u32 = limits.event_drop_divisor;
        const event_drop_count: u32 = @divFloor(capacity.event_count_max, event_drop_divisor);
        const event_text_bytes_max: u32 = capacity.event_count_max * event_value_bytes_max * 2;

        pub const comment_count_max: u32 = capacity.comment_count_max;
        pub const comment_text_bytes_max: u32 = capacity.comment_text_bytes_max;
        pub const event_count_max: u32 = capacity.event_count_max;

        pub fn init(history: *History) void {
            history.comments.count = 0;
            history.comment_text.array.count = 0;
            history.comment_sequence = 0;
            history.events.count = 0;
            history.event_text.array.count = 0;
            history.event_sequence = 0;

            assert(history.comments.slice().len == 0);
            assert(history.events.slice().len == 0);
        }

        pub fn comment_body(history: *const History, comment: *const Comment) []const u8 {
            assert(comment.body.offset + comment.body.length <= history.comment_text.count());
            assert(comment.sequence <= history.comment_sequence);

            const text = history.comment_text.slice();
            return text[comment.body.offset..][0..comment.body.length];
        }

        pub fn comment_count_of(history: *const History, issue: Slot) u32 {
            assert(history.comments.count <= capacity.comment_count_max);
            assert(history.comment_sequence >= history.comments.count);

            var count: u32 = 0;

            for (history.comments.slice()) |*comment| {
                if (comment.issue == issue) count += 1;
            }

            assert(count <= history.comments.count);

            return count;
        }

        pub fn comment_fits(history: *const History, body_bytes: u32) bool {
            assert(body_bytes <= limits.comment_bytes_max);
            assert(history.comments.count <= capacity.comment_count_max);

            if (history.comments.full()) return false;
            return body_bytes <= capacity.comment_text_bytes_max - history.comment_text.count();
        }

        pub fn comment_add(history: *History, draft: *const Comment.Draft) *const Comment {
            assert(draft.body.len <= limits.comment_bytes_max);
            assert(history.comment_fits(@intCast(draft.body.len)));

            const offset = history.comment_text.count();

            history.comment_text.push(draft.body) catch unreachable;
            history.comment_sequence += 1;

            const comment = history.comments.push_slot_assume_capacity();

            comment.* = .{
                .actor = draft.actor,
                .body = .{ .offset = offset, .length = @intCast(draft.body.len) },
                .created_ms = draft.created_ms,
                .issue = draft.issue,
                .sequence = history.comment_sequence,
            };

            assert(std.mem.eql(u8, history.comment_body(comment), draft.body));

            return comment;
        }

        pub fn comment_find(history: *const History, sequence: u32) ?*const Comment {
            assert(sequence > 0);
            assert(sequence <= history.comment_sequence);

            const comments = history.comments.slice();
            const position = std.sort.binarySearch(Comment, comments, sequence, comment_order);
            const found = position orelse return null;

            assert(comments[found].sequence == sequence);

            return &comments[found];
        }

        pub fn event_add(history: *History, draft: *const Event.Draft) void {
            assert(draft.value_new.len <= event_value_bytes_max);
            assert(draft.value_old.len <= event_value_bytes_max);

            if (history.events.full()) history.events_drop(event_drop_count);

            const value_new = history.event_text_push(draft.value_new);
            const value_old = history.event_text_push(draft.value_old);

            history.event_sequence += 1;

            history.events.push_slot_assume_capacity().* = .{
                .actor = draft.actor,
                .at_ms = draft.at_ms,
                .issue = draft.issue,
                .kind = draft.kind,
                .sequence = history.event_sequence,
                .value_new = value_new,
                .value_old = value_old,
            };

            assert(history.events.count <= capacity.event_count_max);
            assert(history.event_text.count() <= event_text_bytes_max);
        }

        pub fn event_value(history: *const History, span: Span) []const u8 {
            assert(span.length <= event_value_bytes_max);
            assert(span.offset + span.length <= history.event_text.count());

            return history.event_text.slice()[span.offset..][0..span.length];
        }

        pub fn issue_forget(history: *History, issue: Slot) void {
            assert(@backingInt(issue) < capacity.issue_count_max);
            assert(history.comments.count <= capacity.comment_count_max);
            assert(history.events.count <= capacity.event_count_max);

            const comments_kept = comments_filter(history, issue);
            const events_kept = events_filter(history, issue, 0);

            history.comments.truncate(comments_kept);
            history.events.truncate(events_kept);

            for (history.comments.slice()) |*comment| assert(comment.issue != issue);
            for (history.events.slice()) |*event| assert(event.issue != issue);
        }

        fn events_drop(history: *History, count: u32) void {
            assert(count > 0);
            assert(count <= history.events.count);

            const issue_none: ?Slot = null;
            const kept = events_filter(history, issue_none, count);

            history.events.truncate(kept);

            assert(history.events.count + count <= capacity.event_count_max);
        }

        fn event_text_push(history: *History, value: []const u8) Span {
            assert(value.len <= event_value_bytes_max);
            assert(history.event_text.count() + value.len <= event_text_bytes_max);

            const offset = history.event_text.count();

            history.event_text.push(value) catch unreachable;

            return .{ .offset = offset, .length = @intCast(value.len) };
        }

        fn comments_filter(history: *History, issue: Slot) u32 {
            assert(history.comments.count <= capacity.comment_count_max);
            assert(history.comment_text.count() <= capacity.comment_text_bytes_max);

            const comments = history.comments.slice_mutable();
            const text = history.comment_text.slice_mutable();

            var kept: u32 = 0;
            var text_end: u32 = 0;

            for (comments) |comment| {
                if (comment.issue == issue) continue;

                const source = text[comment.body.offset..][0..comment.body.length];

                std.mem.copyForwards(u8, text[text_end..][0..source.len], source);

                comments[kept] = comment;
                comments[kept].body.offset = text_end;
                text_end += comment.body.length;
                kept += 1;
            }

            history.comment_text.truncate(text_end);

            assert(kept <= comments.len);
            assert(text_end <= text.len);

            return kept;
        }

        fn events_filter(history: *History, issue: ?Slot, skip: u32) u32 {
            if (issue) |slot| assert(@backingInt(slot) < capacity.issue_count_max);
            assert(skip <= history.events.count);
            assert(history.event_text.count() <= event_text_bytes_max);

            const events = history.events.slice_mutable();
            const text = history.event_text.slice_mutable();

            var kept: u32 = 0;
            var text_end: u32 = 0;

            for (events[skip..]) |event| {
                if (issue) |forgotten| {
                    if (event.issue == forgotten) continue;
                }

                var moved = event;

                moved.value_new = span_move(text, event.value_new, text_end);

                moved.value_old = span_move(
                    text,
                    event.value_old,
                    text_end + event.value_new.length,
                );

                text_end += event.value_new.length + event.value_old.length;
                events[kept] = moved;
                kept += 1;
            }

            history.event_text.truncate(text_end);

            assert(kept + skip <= events.len);
            assert(text_end <= text.len);

            return kept;
        }
    };
}

fn span_move(text: []u8, span: Span, offset: u32) Span {
    assert(offset <= span.offset);
    assert(span.offset + span.length <= text.len);

    const source = text[span.offset..][0..span.length];

    std.mem.copyForwards(u8, text[offset..][0..span.length], source);

    return .{ .offset = offset, .length = span.length };
}

fn comment_order(sequence: u32, comment: Comment) std.math.Order {
    assert(sequence > 0);
    assert(comment.sequence > 0);

    return std.math.order(sequence, comment.sequence);
}

const TestHistory = HistoryType(.{
    .comment_count_max = 4,
    .comment_text_bytes_max = 32,
    .event_count_max = 16,
    .issue_count_max = 4,
});

test "forgetting an issue removes its entries and keeps the rest in order" {
    const history = try std.testing.allocator.create(TestHistory);
    defer std.testing.allocator.destroy(history);

    history.init();

    const first: Slot = @fromBackingInt(@as(u16, 1));
    const second: Slot = @fromBackingInt(@as(u16, 2));

    _ = history.comment_add(&.{ .actor = .self, .body = "alpha", .created_ms = 1, .issue = first });
    _ = history.comment_add(&.{ .actor = .self, .body = "beta", .created_ms = 2, .issue = second });
    _ = history.comment_add(&.{ .actor = .self, .body = "gamma", .created_ms = 3, .issue = first });

    for (0..3) |index| {
        history.event_add(&.{
            .actor = .self,
            .at_ms = index,
            .issue = if (index == 1) second else first,
            .kind = .title,
            .value_new = "new",
            .value_old = "old",
        });
    }

    history.issue_forget(first);

    try std.testing.expectEqual(@as(u32, 1), history.comments.count);
    try std.testing.expectEqualStrings("beta", history.comment_body(history.comments.get(0)));
    try std.testing.expectEqual(@as(u32, 1), history.events.count);
    try std.testing.expectEqualStrings("new", history.event_value(history.events.get(0).value_new));
    try std.testing.expectEqual(@as(u32, 4), history.comment_text.count());
    try std.testing.expect(history.comment_fits(28));
    try std.testing.expect(!history.comment_fits(29));
    try std.testing.expectEqual(@as(?*const Comment, null), history.comment_find(1));
    try std.testing.expectEqual(@as(u32, 2), history.comment_find(2).?.sequence);
}

test "a full event store drops its oldest sixteenth" {
    const history = try std.testing.allocator.create(TestHistory);
    defer std.testing.allocator.destroy(history);

    history.init();

    const issue: Slot = @fromBackingInt(@as(u16, 0));

    for (0..TestHistory.event_count_max + 1) |index| {
        var value: [4]u8 = undefined;

        const text = try std.mem.print(&value, "{d}", .{index});

        history.event_add(&.{
            .actor = .self,
            .at_ms = index,
            .issue = issue,
            .kind = .title,
            .value_new = text,
            .value_old = "",
        });
    }

    try std.testing.expectEqual(@as(u32, TestHistory.event_count_max), history.events.count);
    try std.testing.expectEqualStrings("1", history.event_value(history.events.get(0).value_new));
    try std.testing.expectEqual(@as(u32, 2), history.events.get(0).sequence);
}
