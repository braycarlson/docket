const std = @import("std");
const Actor = @import("actor.zig").Actor;
const Issue = @import("issue.zig").Issue;
const IssueKey = @import("key.zig").IssueKey;
const Label = @import("label.zig").Label;
const ProjectKey = @import("key.zig").ProjectKey;

pub const Operation = union(Kind) {
    comment_add: CommentAdd,
    issue_change: IssueEdit,
    issue_create: Draft,
    issue_delete: IssueKey,
    label_create: []const u8,
    label_delete: Label.Name,
    project_create: ProjectDraft,
    project_delete: ProjectKey,
    project_rename: ProjectRename,

    pub const Kind = enum {
        comment_add,
        issue_change,
        issue_create,
        issue_delete,
        label_create,
        label_delete,
        project_create,
        project_delete,
        project_rename,
    };

    pub const CommentAdd = struct {
        body: []const u8,
        issue: IssueKey,
    };

    pub const IssueEdit = struct {
        change: IssueChange,
        issue: IssueKey,
    };

    pub const IssueChange = union(Field) {
        blocked_by: []const IssueKey,
        description: []const u8,
        estimate_minutes: ?f64,
        labels: []const Label.Name,
        parent: ?IssueKey,
        priority: Issue.Priority,
        status: Issue.Status,
        title: []const u8,

        pub const Field = enum {
            blocked_by,
            description,
            estimate_minutes,
            labels,
            parent,
            priority,
            status,
            title,
        };
    };

    pub const Draft = struct {
        blocked_by: []const IssueKey,
        description: []const u8,
        estimate_minutes: ?f64,
        labels: []const Label.Name,
        parent: ?IssueKey,
        priority: Issue.Priority,
        project: ProjectKey,
        status: Issue.Status,
        title: []const u8,
    };

    pub const ProjectDraft = struct {
        key: []const u8,
        name: []const u8,
    };

    pub const ProjectRename = struct {
        key: ProjectKey,
        name: []const u8,
    };
};

pub const Command = struct {
    actor: Actor,
    at_ms: u64,
    operation: Operation,
};

test "an operation names its kind" {
    const operation: Operation = .{ .label_create = "bug" };

    try std.testing.expectEqual(Operation.Kind.label_create, std.meta.activeTag(operation));
    try std.testing.expectEqual(@as(usize, 8), std.enums.values(Operation.IssueChange.Field).len);
}
