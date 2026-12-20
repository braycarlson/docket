const std = @import("std");
const json = @import("json");
const IssueKey = @import("key.zig").IssueKey;
const operation_module = @import("operation.zig");
const Problem = @import("problem.zig").Problem;
const store_module = @import("store.zig");
const tracker_module = @import("tracker.zig");
const wire = @import("wire.zig");

const assert = std.debug.assert;
const Command = operation_module.Command;
const Operation = operation_module.Operation;
const WriteError = wire.WriteError;
const save_message = "docket could not save the change to disk.";

pub fn detail_write(
    comptime Tracker: type,
    tracker: *const Tracker,
    writer: *json.Writer,
    key: *const IssueKey,
) WriteError!void {
    assert(key.length > 0);
    assert(!writer.done);

    const slot = tracker.issues.find(key) orelse {
        const problem = Problem.init(.issue, &.{ key.slice(), " does not exist." });
        return wire.problem_write(writer, &problem);
    };

    try writer.object_begin();
    try writer.key("ok");
    try writer.boolean(true);
    try writer.key("value");
    try wire.detail_write(Tracker, tracker, writer, slot);
    try writer.object_end();
}

pub fn commit_write(
    comptime Tracker: type,
    tracker: *const Tracker,
    writer: *json.Writer,
    command: *const Command,
    commit: *const store_module.Commit,
) WriteError!void {
    assert(command.actor.length > 0);
    assert(!writer.done);

    switch (commit.*) {
        .applied => |outcome| try success_write(Tracker, tracker, writer, outcome),
        .failed => {
            const problem = Problem.init(field_of(command.operation), &.{save_message});

            try wire.problem_write(writer, &problem);
        },
        .refused => |*problem| try wire.problem_write(writer, problem),
        .unchanged => {
            const key = &command.operation.issue_change.issue;
            const slot = tracker.issues.find(key) orelse unreachable;

            try success_write(Tracker, tracker, writer, .{ .issue = slot });
        },
    }
}

fn success_write(
    comptime Tracker: type,
    tracker: *const Tracker,
    writer: *json.Writer,
    outcome: tracker_module.Outcome,
) WriteError!void {
    assert(!writer.done);
    assert(!writer.string_open);

    try writer.object_begin();
    try writer.key("ok");
    try writer.boolean(true);
    try writer.key("value");

    switch (outcome) {
        .comment => |sequence| {
            const comment = tracker.history.comment_find(sequence) orelse unreachable;

            try wire.comment_write(Tracker, tracker, writer, comment);
        },
        .issue => |slot| try wire.issue_write(Tracker, tracker, writer, slot),
        .issue_deleted => |*key| try writer.string(key.slice()),
        .label => |*name| {
            const index = tracker.label_index(name) orelse unreachable;

            try wire.label_write(writer, tracker.labels.get(index));
        },
        .label_deleted => |*name| try writer.string(name.slice()),
        .project => |*key| {
            const index = tracker.project_index(key) orelse unreachable;

            try wire.project_write(writer, tracker.projects.get(index));
        },
        .project_deleted => |*key| try writer.string(key.slice()),
    }

    try writer.object_end();
}

fn field_of(operation: Operation) Problem.Field {
    return switch (operation) {
        .comment_add => .comment,
        .issue_change, .issue_create, .issue_delete => .issue,
        .label_create, .label_delete => .label,
        .project_create, .project_delete, .project_rename => .project,
    };
}
