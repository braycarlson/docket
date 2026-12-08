const std = @import("std");
const bounded = @import("bounded");
const Label = @import("label.zig").Label;
const limits = @import("limits.zig");
const IssueKey = @import("key.zig").IssueKey;
const ProjectKey = @import("key.zig").ProjectKey;

const assert = std.debug.assert;

pub const Issue = struct {
    blocked_by: Blockers,
    closed_ms: ?u64,
    created_ms: u64,
    description: Description,
    estimate_minutes: ?u16,
    key: IssueKey,
    labels: Labels,
    number: u32,
    parent: ?Slot,
    priority: Priority,
    project: ProjectKey,
    status: Status,
    title: Title,
    updated_ms: u64,

    pub const Blockers = bounded.ArrayType(Slot, limits.issue_blocker_count_max);
    pub const Description = bounded.BufferType(limits.description_bytes_max);
    pub const Labels = bounded.ArrayType(Label.Name, limits.issue_label_count_max);
    pub const Title = bounded.BufferType(limits.title_bytes_max);
    pub const Slot = enum(u16) { _ };

    pub const Priority = enum {
        urgent,
        high,
        medium,
        low,
        none,
    };

    pub const Status = enum {
        backlog,
        todo,
        in_progress,
        in_review,
        done,
        canceled,

        pub fn is_closed(status: Status) bool {
            return switch (status) {
                .backlog, .todo, .in_progress, .in_review => false,
                .done, .canceled => true,
            };
        }
    };

    pub fn has_label(issue: *const Issue, name: *const Label.Name) bool {
        assert(issue.labels.count <= limits.issue_label_count_max);
        assert(name.length > 0);

        for (issue.labels.slice()) |*label| {
            if (label.eql(name.slice())) return true;
        }

        return false;
    }

    pub fn has_blocker(issue: *const Issue, slot: Slot) bool {
        assert(@backingInt(slot) < limits.issue_count_max);
        assert(issue.blocked_by.count <= limits.issue_blocker_count_max);
        assert(issue.number >= 1);

        return std.mem.findScalar(Slot, issue.blocked_by.slice(), slot) != null;
    }

    pub fn is_closed_consistent(issue: *const Issue) bool {
        assert(issue.updated_ms >= issue.created_ms);
        assert(issue.number >= 1);

        return issue.status.is_closed() == (issue.closed_ms != null);
    }
};

test "a closed status pairs with a closing time" {
    try std.testing.expect(Issue.Status.done.is_closed());
    try std.testing.expect(Issue.Status.canceled.is_closed());
    try std.testing.expect(!Issue.Status.in_review.is_closed());
    try std.testing.expectEqual(@as(usize, 6), std.enums.values(Issue.Status).len);
}
