const std = @import("std");
const Actor = @import("actor.zig").Actor;
const Issue = @import("issue.zig").Issue;
const IssueKey = @import("key.zig").IssueKey;
const Label = @import("label.zig").Label;
const limits = @import("limits.zig");
const operation_module = @import("operation.zig");
const ProjectKey = @import("key.zig").ProjectKey;
const tracker_module = @import("tracker.zig");
const wire = @import("wire.zig");

const assert = std.debug.assert;
const testing = std.testing;
const Command = operation_module.Command;
const Operation = operation_module.Operation;

const Tracker = tracker_module.TrackerType(.{
    .change_count_max = 64,
    .comment_count_max = 8,
    .comment_text_bytes_max = 256,
    .event_count_max = 64,
    .issue_count_max = 16,
});

const Fixture = struct {
    tracker: *Tracker,
    at_ms: u64,

    fn init() !Fixture {
        const tracker = try testing.allocator.create(Tracker);

        tracker.init();

        return .{ .tracker = tracker, .at_ms = 1_000 };
    }

    fn deinit(fixture: *Fixture) void {
        fixture.tracker.invariants_check();
        testing.allocator.destroy(fixture.tracker);
    }

    fn run(fixture: *Fixture, operation: Operation) !tracker_module.Outcome {
        assert(is_operation_bounded(&operation));
        assert(fixture.at_ms > 0);

        switch (fixture.tracker.check(&operation)) {
            .accepted => {},
            .refused => |problem| {
                std.debug.print("refused: {s}\n", .{problem.message()});

                return error.Refused;
            },
            .unchanged => return error.Unchanged,
        }

        fixture.at_ms += 1;

        const command: Command = .{
            .actor = .self,
            .at_ms = fixture.at_ms,
            .operation = operation,
        };

        const outcome = fixture.tracker.apply(&command);

        fixture.tracker.invariants_check();

        return outcome;
    }

    fn refused(fixture: *Fixture, operation: Operation) ![]const u8 {
        assert(is_operation_bounded(&operation));
        const verdict = fixture.tracker.check(&operation);

        return switch (verdict) {
            .refused => |problem| try testing.allocator.dupe(u8, problem.message()),
            .accepted, .unchanged => error.Accepted,
        };
    }

    fn expect_refused(fixture: *Fixture, operation: Operation, message: []const u8) !void {
        assert(is_operation_bounded(&operation));

        const found = try fixture.refused(operation);
        defer testing.allocator.free(found);

        try testing.expectEqualStrings(message, found);
    }

    fn issue(fixture: *const Fixture, text: []const u8) *const Issue {
        assert(text.len > 0);
        assert(text.len <= limits.issue_key_bytes_max);
        const key = IssueKey.parse(text) orelse unreachable;

        return fixture.tracker.issue_of(&key) orelse unreachable;
    }
};

fn key_of(text: []const u8) IssueKey {
    assert(text.len > 0);
    assert(text.len <= limits.issue_key_bytes_max);

    return IssueKey.parse(text) orelse unreachable;
}

fn project_of(text: []const u8) ProjectKey {
    assert(text.len >= limits.project_key_length_min);
    assert(text.len <= limits.project_key_length_max);

    return ProjectKey.parse(text) orelse unreachable;
}

fn name_of(text: []const u8) Label.Name {
    assert(text.len > 0);
    assert(text.len <= limits.label_name_length_max);

    return Label.Name.parse(text) orelse unreachable;
}

fn draft(project: ProjectKey, title: []const u8) Operation {
    assert(project.length > 0);
    assert(title.len <= limits.text_bytes_max);

    return .{ .issue_create = .{
        .blocked_by = &.{},
        .description = "",
        .estimate_minutes = null,
        .labels = &.{},
        .parent = null,
        .priority = .none,
        .project = project,
        .status = .todo,
        .title = title,
    } };
}

fn change(issue: []const u8, value: Operation.IssueChange) Operation {
    assert(issue.len > 0);
    assert(is_change_bounded(&value));

    return .{ .issue_change = .{ .change = value, .issue = key_of(issue) } };
}

fn projects_two(fixture: *Fixture) !void {
    _ = try fixture.run(.{ .project_create = .{ .key = "WEB", .name = "Web App" } });
    _ = try fixture.run(.{ .project_create = .{ .key = "API", .name = "Billing API" } });
}

test "issues number per project and closing sets and clears the closing time" {
    var fixture = try Fixture.init();
    defer fixture.deinit();

    try projects_two(&fixture);

    _ = try fixture.run(draft(project_of("WEB"), "Retry failed uploads"));
    _ = try fixture.run(draft(project_of("API"), "Escape user names"));
    _ = try fixture.run(draft(project_of("WEB"), "Cache the avatar"));

    try testing.expectEqual(@as(u32, 2), fixture.issue("WEB-2").number);
    try testing.expectEqual(@as(?u64, null), fixture.issue("WEB-1").closed_ms);

    _ = try fixture.run(change("WEB-1", .{ .status = .done }));

    const closed = fixture.issue("WEB-1").closed_ms orelse return error.ClosedMissing;

    _ = try fixture.run(change("WEB-1", .{ .status = .canceled }));

    try testing.expectEqual(@as(?u64, closed), fixture.issue("WEB-1").closed_ms);

    _ = try fixture.run(change("WEB-1", .{ .status = .in_progress }));

    try testing.expectEqual(@as(?u64, null), fixture.issue("WEB-1").closed_ms);

    try testing.expectError(
        error.Unchanged,
        fixture.run(change("WEB-1", .{ .status = .in_progress })),
    );
}

test "each operation queues the changes and events the frontend's fake queues" {
    var fixture = try Fixture.init();
    defer fixture.deinit();

    try projects_two(&fixture);

    try testing.expectEqual(@as(u64, 2), fixture.tracker.changes.sequence);

    _ = try fixture.run(draft(project_of("WEB"), "Retry failed uploads"));
    _ = try fixture.run(.{ .comment_add = .{ .body = "Reproduced.", .issue = key_of("WEB-1") } });

    try testing.expectEqual(@as(u64, 5), fixture.tracker.changes.sequence);
    try testing.expectEqual(@as(u32, 2), fixture.tracker.history.events.count);

    _ = try fixture.run(.{ .project_rename = .{ .key = project_of("WEB"), .name = "Web App" } });

    try testing.expectEqual(@as(u64, 6), fixture.tracker.changes.sequence);
}

test "the draft rules match the frontend's messages" {
    var fixture = try Fixture.init();
    defer fixture.deinit();

    try projects_two(&fixture);

    _ = try fixture.run(draft(project_of("API"), "Escape user names"));

    try fixture.expect_refused(
        draft(project_of("OPS"), "Rotate keys"),
        "Project OPS does not exist.",
    );

    try fixture.expect_refused(
        draft(project_of("WEB"), "Rotate keys."),
        "Title ends with a period; remove it.",
    );

    var parented = draft(project_of("WEB"), "Rotate keys");

    parented.issue_create.parent = key_of("API-1");

    try fixture.expect_refused(parented, "API-1 is in another project.");

    parented.issue_create.parent = key_of("WEB-9");

    try fixture.expect_refused(parented, "WEB-9 does not exist.");

    var estimated = draft(project_of("WEB"), "Rotate keys");

    estimated.issue_create.estimate_minutes = 20;

    try fixture.expect_refused(
        estimated,
        "Estimate is a whole number of quarter hours, up to 1,000 hours.",
    );

    var labeled = draft(project_of("WEB"), "Rotate keys");

    labeled.issue_create.labels = &.{name_of("bug")};

    try fixture.expect_refused(labeled, "Label bug does not exist.");

    var blocked = draft(project_of("WEB"), "Rotate keys");

    blocked.issue_create.blocked_by = &.{ key_of("API-1"), key_of("API-1") };

    try fixture.expect_refused(blocked, "Blockers repeat an issue.");
}

test "blockers refuse a cycle and parents refuse a loop or too deep a nest" {
    var fixture = try Fixture.init();
    defer fixture.deinit();

    try projects_two(&fixture);

    for (0..10) |_| _ = try fixture.run(draft(project_of("WEB"), "Nest"));

    _ = try fixture.run(change("WEB-2", .{ .blocked_by = &.{key_of("WEB-1")} }));

    try fixture.expect_refused(
        change("WEB-1", .{ .blocked_by = &.{key_of("WEB-2")} }),
        "Those blockers would make WEB-1 block itself.",
    );

    try fixture.expect_refused(
        change("WEB-1", .{ .blocked_by = &.{key_of("WEB-1")} }),
        "An issue cannot block itself.",
    );

    for (2..10) |number| {
        var key_text: [16]u8 = undefined;
        var parent_text: [16]u8 = undefined;

        const child = try std.mem.print(&key_text, "WEB-{d}", .{number});
        const parent = try std.mem.print(&parent_text, "WEB-{d}", .{number - 1});

        _ = try fixture.run(change(child, .{ .parent = key_of(parent) }));
    }

    try fixture.expect_refused(
        change("WEB-10", .{ .parent = key_of("WEB-9") }),
        "Issues nest at most 8 levels deep.",
    );

    try fixture.expect_refused(
        change("WEB-1", .{ .parent = key_of("WEB-3") }),
        "WEB-3 is already under WEB-1.",
    );

    try fixture.expect_refused(
        change("WEB-4", .{ .parent = key_of("WEB-4") }),
        "An issue cannot be its own parent.",
    );
}

test "deleting an issue clears the references to it and forgets its history" {
    var fixture = try Fixture.init();
    defer fixture.deinit();

    try projects_two(&fixture);

    for (0..3) |_| _ = try fixture.run(draft(project_of("WEB"), "Work"));

    _ = try fixture.run(change("WEB-2", .{ .parent = key_of("WEB-1") }));
    _ = try fixture.run(change("WEB-3", .{ .blocked_by = &.{key_of("WEB-1")} }));
    _ = try fixture.run(.{ .comment_add = .{ .body = "Started.", .issue = key_of("WEB-1") } });

    const sequence = fixture.tracker.changes.sequence;

    _ = try fixture.run(.{ .issue_delete = key_of("WEB-1") });

    try testing.expectEqual(sequence + 3, fixture.tracker.changes.sequence);
    try testing.expectEqual(@as(?Issue.Slot, null), fixture.issue("WEB-2").parent);
    try testing.expectEqual(@as(u32, 0), fixture.issue("WEB-3").blocked_by.count);
    try testing.expectEqual(@as(u32, 0), fixture.tracker.history.comments.count);

    const events = fixture.tracker.history.events.slice();
    const last = &events[events.len - 1];

    try testing.expectEqual(history_kind.blocked_by, last.kind);
    try testing.expectEqualStrings("WEB-1", fixture.tracker.history.event_value(last.value_old));

    _ = try fixture.run(draft(project_of("WEB"), "After"));

    try testing.expect(fixture.tracker.issue_of(&key_of("WEB-4")) != null);
}

const history_kind = @import("history.zig").Event.Kind;

test "deleting a label removes it from every issue that carries it" {
    var fixture = try Fixture.init();
    defer fixture.deinit();

    try projects_two(&fixture);

    _ = try fixture.run(.{ .label_create = "bug" });
    _ = try fixture.run(.{ .label_create = "ux" });

    try fixture.expect_refused(.{ .label_create = "bug" }, "Label bug exists.");

    var labeled = draft(project_of("WEB"), "Fix the parser");

    labeled.issue_create.labels = &.{ name_of("bug"), name_of("ux") };

    _ = try fixture.run(labeled);
    _ = try fixture.run(.{ .label_delete = name_of("bug") });

    const labels = fixture.issue("WEB-1").labels.slice();

    try testing.expectEqual(@as(usize, 1), labels.len);
    try testing.expectEqualStrings("ux", labels[0].slice());
    try testing.expectEqual(Label.Hue.green, fixture.tracker.labels.get(0).hue);
}

test "deleting a project deletes its issues, clears links into it, and frees its key" {
    var fixture = try Fixture.init();
    defer fixture.deinit();

    try projects_two(&fixture);

    for (0..3) |_| _ = try fixture.run(draft(project_of("WEB"), "Work"));
    for (0..2) |_| _ = try fixture.run(draft(project_of("API"), "Billing"));

    _ = try fixture.run(change("WEB-2", .{ .parent = key_of("WEB-1") }));
    _ = try fixture.run(change("API-1", .{ .blocked_by = &.{key_of("WEB-3")} }));
    _ = try fixture.run(.{ .comment_add = .{ .body = "Started.", .issue = key_of("WEB-1") } });
    _ = try fixture.run(.{ .comment_add = .{ .body = "Queued.", .issue = key_of("API-2") } });

    const api_updated_ms = fixture.issue("API-2").updated_ms;
    const outcome = try fixture.run(.{ .project_delete = project_of("WEB") });
    const last = fixture.tracker.changes.get(fixture.tracker.changes.sequence);

    try testing.expectEqual(api_updated_ms, fixture.issue("API-2").updated_ms);
    try testing.expect(outcome.project_deleted.eql("WEB"));
    try testing.expect(last.subject.project_deleted.eql("WEB"));
    try testing.expectEqual(@as(?u32, null), fixture.tracker.project_index(&project_of("WEB")));
    try testing.expectEqual(@as(u32, 1), fixture.tracker.projects.count);
    try testing.expectEqual(@as(u32, 2), fixture.tracker.issues.count());
    try testing.expectEqual(@as(u32, 0), fixture.issue("API-1").blocked_by.count);
    try testing.expectEqual(@as(u32, 1), fixture.tracker.history.comments.count);

    for ([_][]const u8{ "WEB-1", "WEB-2", "WEB-3" }) |text| {
        try testing.expectEqual(@as(?*const Issue, null), fixture.tracker.issue_of(&key_of(text)));
    }

    const saved = fixture.tracker.changes.get(1);

    try testing.expect(saved.subject.project_saved.eql("WEB"));
    try testing.expect(!wire.change_is_live(Tracker, fixture.tracker, saved));

    try fixture.expect_refused(
        .{ .project_delete = project_of("WEB") },
        "Project WEB does not exist.",
    );

    _ = try fixture.run(.{ .project_create = .{ .key = "WEB", .name = "Web App" } });
    _ = try fixture.run(draft(project_of("WEB"), "Again"));

    try testing.expectEqualStrings("Again", fixture.issue("WEB-1").title.slice());
}

test "a full tracker refuses with its limit" {
    var fixture = try Fixture.init();
    defer fixture.deinit();

    try projects_two(&fixture);

    for (0..Tracker.Issues.capacity_max) |_| _ = try fixture.run(draft(project_of("WEB"), "Fill"));

    try fixture.expect_refused(
        draft(project_of("WEB"), "One more"),
        "The tracker holds 16 issues, its limit.",
    );

    for (0..Tracker.History.comment_count_max) |_| {
        _ = try fixture.run(.{ .comment_add = .{ .body = "Noted.", .issue = key_of("WEB-1") } });
    }

    try fixture.expect_refused(
        .{ .comment_add = .{ .body = "Noted.", .issue = key_of("WEB-2") } },
        "The tracker holds 8 comments, its limit.",
    );

    try fixture.expect_refused(
        .{ .project_create = .{ .key = "web", .name = "Lower" } },
        "Project key is 2 to 6 capital letters or digits, starting with a letter.",
    );
}

test "a project refuses an issue once it has used its last issue number" {
    var fixture = try Fixture.init();
    defer fixture.deinit();

    try projects_two(&fixture);

    const key = project_of("WEB");
    const index = fixture.tracker.project_index(&key) orelse unreachable;

    fixture.tracker.projects.get_mutable(index).number_next = limits.issue_number_max;

    _ = try fixture.run(draft(project_of("WEB"), "Cache the avatar"));

    try testing.expectEqual(limits.issue_number_max, fixture.issue("WEB-9999999").number);

    try fixture.expect_refused(
        draft(project_of("WEB"), "Cache the avatar"),
        "Project WEB has used its last issue number.",
    );

    try fixture.expect_refused(draft(project_of("WEB"), ""), "Title is empty.");
}

test "a replay of the same commands rebuilds the same tracker" {
    var fixture = try Fixture.init();
    defer fixture.deinit();

    const replica = try testing.allocator.create(Tracker);
    defer testing.allocator.destroy(replica);

    replica.init();

    const operations = [_]Operation{
        .{ .project_create = .{ .key = "WEB", .name = "Web App" } },
        .{ .label_create = "bug" },
        draft(project_of("WEB"), "Retry failed uploads"),
        draft(project_of("WEB"), "Cache the avatar"),
        change("WEB-2", .{ .parent = key_of("WEB-1") }),
        change("WEB-1", .{ .estimate_minutes = 90 }),
        change("WEB-1", .{ .labels = &.{name_of("bug")} }),
        .{ .comment_add = .{ .body = "Reproduced on the second tab.", .issue = key_of("WEB-1") } },
        .{ .issue_delete = key_of("WEB-1") },
    };

    for (operations) |operation| {
        _ = try fixture.run(operation);

        const command: Command = .{
            .actor = Actor.self,
            .at_ms = fixture.at_ms,
            .operation = operation,
        };

        _ = replica.apply(&command);
    }

    try testing.expectEqual(fixture.tracker.changes.sequence, replica.changes.sequence);
    try testing.expectEqual(fixture.tracker.history.events.count, replica.history.events.count);
    try testing.expectEqualStrings(fixture.issue("WEB-2").title.slice(), "Cache the avatar");
    try testing.expectEqual(@as(?Issue.Slot, null), fixture.issue("WEB-2").parent);
}

fn is_operation_bounded(operation: *const Operation) bool {
    return switch (operation.*) {
        .comment_add => |*request| request.body.len <= limits.text_bytes_max,
        .issue_change => |*edit| is_change_bounded(&edit.change),
        .issue_create => |*request| request.title.len <= limits.text_bytes_max,
        .issue_delete, .label_delete => true,
        .label_create => |name| name.len <= limits.input_length_max,
        .project_create => |*request| request.name.len <= limits.text_bytes_max,
        .project_delete => true,
        .project_rename => |*request| request.name.len <= limits.text_bytes_max,
    };
}

fn is_change_bounded(value: *const Operation.IssueChange) bool {
    return switch (value.*) {
        .blocked_by => |keys| keys.len <= limits.input_length_max,
        .description, .title => |text| text.len <= limits.text_bytes_max,
        .estimate_minutes => |minutes| if (minutes) |found| !std.math.isNan(found) else true,
        .labels => |names| names.len <= limits.input_length_max,
        .parent, .priority, .status => true,
    };
}
