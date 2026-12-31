const std = @import("std");
const bounded = @import("bounded");
const json = @import("json");
const Actor = @import("../actor.zig").Actor;
const estimate = @import("../estimate.zig");
const Issue = @import("../issue.zig").Issue;
const IssueKey = @import("../key.zig").IssueKey;
const Label = @import("../label.zig").Label;
const limits = @import("../limits.zig");
const operation_module = @import("../operation.zig");
const ProjectKey = @import("../key.zig").ProjectKey;
const store_module = @import("../store.zig");
const tracker_module = @import("../tracker.zig");

const assert = std.debug.assert;
const testing = std.testing;
const Operation = operation_module.Operation;
const Slot = Issue.Slot;

pub const text_bytes_max: u32 = 256 * 1024;
pub const Text = bounded.BufferType(text_bytes_max);
pub const Outcome = enum { accepted, refused };

pub const Tool = enum {
    comment_add,
    issue_create,
    issue_get,
    issue_update,
    issues_list,
    label_create,
    project_create,
    projects_list,

    pub fn of(name: []const u8) ?Tool {
        assert(name.len <= limits.text_bytes_max);

        const tool = std.meta.stringToEnum(Tool, name);

        if (tool) |found| assert(std.mem.eql(u8, @tagName(found), name));

        return tool;
    }
};

const list_count_default: u32 = 50;
const list_count_max: u32 = 200;
const comments_shown_max: u32 = 20;
const keys_shown_max: u32 = 50;
const save_message = "docket could not save the change to disk.";
const status_message = "Status is one of backlog, todo, in_progress, in_review, done, or canceled.";
const priority_message = "Priority is one of urgent, high, medium, low, or none.";
const filter_message = "Status is open, closed, all, or one status.";

const status_display = [_]Issue.Status{
    .in_progress,
    .in_review,
    .todo,
    .backlog,
    .done,
    .canceled,
};

pub fn RequestType(comptime Tracker: type) type {
    comptime assert(@hasDecl(Tracker, "Issues"));
    comptime assert(Tracker.Issues.capacity_max > 0);

    return struct {
        actor: Actor,
        arguments: []const u8,
        io: std.Io,
        now_ms: u64,
        region: *json.Region,
        store: *store_module.StoreType(Tracker),
        text: *Text,
        tool: Tool,
    };
}

pub fn run(comptime Tracker: type, request: *const RequestType(Tracker)) Outcome {
    assert(request.arguments.len <= limits.text_bytes_max);
    assert(request.now_ms > 0);

    request.text.clear();

    const outcome = switch (request.tool) {
        .comment_add => comment_add(Tracker, request),
        .issue_create => issue_create(Tracker, request),
        .issue_get => issue_get(Tracker, request),
        .issue_update => issue_update(Tracker, request),
        .issues_list => issues_list(Tracker, request),
        .label_create => label_create(Tracker, request),
        .project_create => project_create(Tracker, request),
        .projects_list => projects_list(Tracker, request),
    };

    assert(request.text.count() > 0);

    return outcome;
}

fn refuse(text: *Text, parts: []const []const u8) Outcome {
    assert(parts.len > 0);
    assert(parts.len <= 8);

    text.clear();

    for (parts) |part| put(text, part);

    return .refused;
}

fn put(text: *Text, bytes: []const u8) void {
    assert(bytes.len <= text_bytes_max);
    assert(text.count() + bytes.len <= text_bytes_max);

    text.push(bytes) catch unreachable;
}

fn arguments_decode(
    comptime Tracker: type,
    comptime Arguments: type,
    request: *const RequestType(Tracker),
    target: *Arguments,
) bool {
    const region = request.region;
    const text = request.text;
    const source = request.arguments;

    assert(source.len <= limits.text_bytes_max);
    assert(region.used <= region.top);

    var diagnostic: json.Diagnostic = undefined;

    json.decode(Arguments, region, source, target, .{
        .diagnostic = &diagnostic,
        .unknown_members = .refused,
    }) catch |err| {
        const member = diagnostic.member;

        _ = switch (err) {
            error.MemberUnknown => refuse(text, &.{ "Unknown argument ", member, "." }),
            error.MemberMissing => refuse(text, &.{ "Argument ", member, " is missing." }),
            error.Mismatch => refuse(text, &.{"An argument has the wrong type; check the schema."}),
            else => refuse(text, &.{"The arguments are not a JSON object."}),
        };

        return false;
    };

    return true;
}

const NoArguments = struct {};

const KeyArguments = struct {
    key: []const u8,
};

const CommentArguments = struct {
    body: []const u8,
    key: []const u8,
};

const LabelArguments = struct {
    name: []const u8,
};

const ProjectArguments = struct {
    key: []const u8,
    name: []const u8,
};

const ListArguments = struct {
    label: ?[]const u8 = null,
    limit: ?u32 = null,
    project: ?[]const u8 = null,
    query: ?[]const u8 = null,
    status: ?[]const u8 = null,
};

const CreateArguments = struct {
    blocked_by: ?[]const []const u8 = null,
    description: ?[]const u8 = null,
    estimate: ?[]const u8 = null,
    labels: ?[]const []const u8 = null,
    parent: ?[]const u8 = null,
    priority: ?[]const u8 = null,
    project: []const u8,
    status: ?[]const u8 = null,
    title: []const u8,
};

const UpdateArguments = struct {
    blocked_by: ?[]const []const u8 = null,
    description: ?[]const u8 = null,
    estimate: ?json.Raw = null,
    key: []const u8,
    labels: ?[]const []const u8 = null,
    parent: ?json.Raw = null,
    priority: ?[]const u8 = null,
    status: ?[]const u8 = null,
    title: ?[]const u8 = null,
};

const Keys = bounded.ArrayType(IssueKey, list_count_max);
const Names = bounded.ArrayType(Label.Name, list_count_max);

fn key_parse(text: *Text, source: []const u8) ?IssueKey {
    assert(source.len <= limits.text_bytes_max);
    assert(text_bytes_max > limits.input_length_max);

    if (source.len <= limits.issue_key_bytes_max) {
        if (IssueKey.parse(source)) |key| return key;
    }

    _ = refuse(text, &.{ clipped(source), " is not an issue key, such as WEB-12." });

    return null;
}

fn keys_parse(text: *Text, sources: []const []const u8, keys: *Keys) bool {
    assert(sources.len < std.math.maxInt(u32));
    assert(keys.count == 0);
    assert(list_count_max > limits.issue_blocker_count_max);

    if (sources.len > list_count_max) {
        _ = refuse(text, &.{"An issue lists at most 16 blockers."});

        return false;
    }

    for (sources) |source| {
        keys.push_slot_assume_capacity().* = key_parse(text, source) orelse return false;
    }

    return true;
}

fn label_parse(text: *Text, source: []const u8) ?Label.Name {
    assert(source.len <= limits.text_bytes_max);
    assert(text_bytes_max > limits.input_length_max);

    if (source.len <= limits.label_name_length_max) {
        if (Label.Name.parse(source)) |name| return name;
    }

    _ = refuse(text, &.{ clipped(source), " is not a label name." });

    return null;
}

fn names_parse(text: *Text, sources: []const []const u8, names: *Names) bool {
    assert(sources.len < std.math.maxInt(u32));
    assert(names.count == 0);
    assert(list_count_max > limits.issue_label_count_max);

    if (sources.len > list_count_max) {
        _ = refuse(text, &.{"An issue carries at most 8 labels."});

        return false;
    }

    for (sources) |source| {
        names.push_slot_assume_capacity().* = label_parse(text, source) orelse return false;
    }

    return true;
}

fn project_parse(text: *Text, source: []const u8) ?ProjectKey {
    assert(source.len <= limits.text_bytes_max);
    assert(limits.project_key_length_max > 0);

    if (ProjectKey.parse(source)) |key| return key;

    _ = refuse(text, &.{ clipped(source), " is not a project key, such as WEB." });

    return null;
}

fn status_parse(text: *Text, source: []const u8) ?Issue.Status {
    assert(source.len <= limits.text_bytes_max);
    assert(text.count() <= text_bytes_max);

    if (std.meta.stringToEnum(Issue.Status, source)) |status| return status;

    _ = refuse(text, &.{status_message});

    return null;
}

fn priority_parse(text: *Text, source: []const u8) ?Issue.Priority {
    assert(source.len <= limits.text_bytes_max);
    assert(text.count() <= text_bytes_max);

    if (std.meta.stringToEnum(Issue.Priority, source)) |priority| return priority;

    _ = refuse(text, &.{priority_message});

    return null;
}

fn estimate_parse(text: *Text, source: []const u8) ?f64 {
    assert(source.len <= limits.text_bytes_max);
    assert(text.count() <= text_bytes_max);

    if (source.len <= limits.input_length_max) {
        if (estimate.parse(source)) |minutes| {
            const result: f64 = @floatFromInt(minutes);

            assert(estimate.is_valid_number(result));

            return result;
        }
    }

    _ = refuse(text, &.{
        "Estimate ",
        clipped(source),
        " is not a duration; use quarter hours, such as 1.5h or 45m.",
    });

    return null;
}

fn clipped(source: []const u8) []const u8 {
    assert(source.len <= limits.text_bytes_max);
    const length = @min(source.len, limits.input_length_max);

    var end = length;

    for (0..limits.point_bytes_max) |_| {
        if (end == source.len) break;
        if (source[end] & 0xc0 != 0x80) break;

        end -= 1;
    }

    assert(end <= source.len);

    return source[0..end];
}

fn commit_run(
    comptime Tracker: type,
    request: *const RequestType(Tracker),
    operation: Operation,
) ?store_module.Commit {
    assert(request.actor.length > 0);
    assert(request.now_ms > 0);

    const command: operation_module.Command = .{
        .actor = request.actor,
        .at_ms = request.now_ms,
        .operation = operation,
    };

    const commit = request.store.commit(request.io, &command);

    switch (commit) {
        .applied, .unchanged => return commit,
        .failed => _ = refuse(request.text, &.{save_message}),
        .refused => |*problem| _ = refuse(request.text, &.{problem.message()}),
    }

    return null;
}

fn comment_add(comptime Tracker: type, request: *const RequestType(Tracker)) Outcome {
    assert(request.tool == .comment_add);
    assert(request.now_ms > 0);

    var arguments: CommentArguments = undefined;

    const parsed = arguments_decode(Tracker, CommentArguments, request, &arguments);

    if (!parsed) return .refused;

    const key = key_parse(request.text, arguments.key) orelse return .refused;
    const operation: Operation = .{ .comment_add = .{ .body = arguments.body, .issue = key } };

    _ = commit_run(Tracker, request, operation) orelse return .refused;

    put(request.text, "Commented on ");
    put(request.text, key.slice());
    put(request.text, ".");

    return .accepted;
}

fn label_create(comptime Tracker: type, request: *const RequestType(Tracker)) Outcome {
    assert(request.tool == .label_create);
    assert(request.now_ms > 0);

    var arguments: LabelArguments = undefined;

    const parsed = arguments_decode(Tracker, LabelArguments, request, &arguments);

    if (!parsed) return .refused;

    const operation: Operation = .{ .label_create = arguments.name };

    _ = commit_run(Tracker, request, operation) orelse return .refused;

    put(request.text, "Created label ");
    put(request.text, arguments.name);
    put(request.text, ".");

    return .accepted;
}

fn project_create(comptime Tracker: type, request: *const RequestType(Tracker)) Outcome {
    assert(request.tool == .project_create);
    assert(request.now_ms > 0);

    var arguments: ProjectArguments = undefined;

    const parsed = arguments_decode(Tracker, ProjectArguments, request, &arguments);

    if (!parsed) return .refused;

    if (arguments.key.len > limits.input_length_max) {
        return refuse(request.text, &.{"Project key is 2 to 6 capital letters or digits."});
    }

    const draft: Operation.ProjectDraft = .{ .key = arguments.key, .name = arguments.name };
    const operation: Operation = .{ .project_create = draft };

    _ = commit_run(Tracker, request, operation) orelse return .refused;

    put(request.text, "Created project ");
    put(request.text, arguments.key);
    put(request.text, ".");

    return .accepted;
}

fn issue_create(comptime Tracker: type, request: *const RequestType(Tracker)) Outcome {
    assert(request.tool == .issue_create);
    assert(request.now_ms > 0);

    var arguments: CreateArguments = undefined;

    const parsed = arguments_decode(Tracker, CreateArguments, request, &arguments);

    if (!parsed) return .refused;

    const text = request.text;

    var parent: ?IssueKey = null;
    var status: Issue.Status = .todo;
    var priority: Issue.Priority = .none;
    var minutes: ?f64 = null;

    if (arguments.parent) |source| parent = key_parse(text, source) orelse return .refused;
    if (arguments.status) |source| status = status_parse(text, source) orelse return .refused;
    if (arguments.priority) |source| priority = priority_parse(text, source) orelse return .refused;
    if (arguments.estimate) |source| minutes = estimate_parse(text, source) orelse return .refused;

    var keys: Keys = .empty;
    var names: Names = .empty;

    if (!keys_parse(text, arguments.blocked_by orelse &.{}, &keys)) return .refused;
    if (!names_parse(text, arguments.labels orelse &.{}, &names)) return .refused;

    const project = project_parse(text, arguments.project) orelse return .refused;

    const operation: Operation = .{ .issue_create = .{
        .blocked_by = keys.slice(),
        .description = arguments.description orelse "",
        .estimate_minutes = minutes,
        .labels = names.slice(),
        .parent = parent,
        .priority = priority,
        .project = project,
        .status = status,
        .title = arguments.title,
    } };

    const commit = commit_run(Tracker, request, operation) orelse return .refused;
    const slot = commit.applied.issue;

    put(text, "Created ");
    line_write(Tracker, request.store.tracker, text, slot);

    return .accepted;
}

const changes_max: u32 = 8;
const Changes = bounded.ArrayType(Operation.IssueChange, changes_max);

fn issue_update(comptime Tracker: type, request: *const RequestType(Tracker)) Outcome {
    assert(request.tool == .issue_update);
    assert(request.now_ms > 0);

    var arguments: UpdateArguments = undefined;

    const parsed = arguments_decode(Tracker, UpdateArguments, request, &arguments);

    if (!parsed) return .refused;

    const key = key_parse(request.text, arguments.key) orelse return .refused;

    var keys: Keys = .empty;
    var names: Names = .empty;
    var changes: Changes = .empty;

    const collection: Collection = .{
        .arguments = &arguments,
        .changes = &changes,
        .keys = &keys,
        .names = &names,
        .region = request.region,
        .text = request.text,
    };

    if (!changes_collect(&collection)) return .refused;

    if (changes.count == 0) return refuse(request.text, &.{"Pass at least one field to change."});

    const tracker = request.store.tracker;

    var accepted: u32 = 0;

    for (changes.slice()) |change| {
        const operation: Operation = .{ .issue_change = .{ .change = change, .issue = key } };

        switch (tracker.check(&operation)) {
            .accepted => accepted += 1,
            .refused => |*problem| return refuse(request.text, &.{problem.message()}),
            .unchanged => {},
        }
    }

    for (changes.slice()) |change| {
        const operation: Operation = .{ .issue_change = .{ .change = change, .issue = key } };

        _ = commit_run(Tracker, request, operation) orelse return .refused;
    }

    const slot = tracker.issues.find(&key) orelse unreachable;

    put(request.text, if (accepted == 0) "No change to " else "Updated ");
    line_write(Tracker, tracker, request.text, slot);

    return .accepted;
}

const Collection = struct {
    arguments: *const UpdateArguments,
    changes: *Changes,
    keys: *Keys,
    names: *Names,
    region: *json.Region,
    text: *Text,
};

fn changes_collect(collection: *const Collection) bool {
    assert(collection.changes.count == 0);
    assert(collection.keys.count == 0);

    const arguments = collection.arguments;
    const changes = collection.changes;
    const text = collection.text;

    if (arguments.title) |title| changes.push_slot_assume_capacity().* = .{ .title = title };

    if (arguments.description) |description| {
        changes.push_slot_assume_capacity().* = .{ .description = description };
    }

    if (arguments.status) |source| {
        const status = status_parse(text, source) orelse return false;

        changes.push_slot_assume_capacity().* = .{ .status = status };
    }

    if (arguments.priority) |source| {
        const priority = priority_parse(text, source) orelse return false;

        changes.push_slot_assume_capacity().* = .{ .priority = priority };
    }

    if (arguments.estimate) |raw| {
        const choice = clearable_estimate(collection, raw.text) orelse return false;

        const minutes: ?f64 = switch (choice) {
            .clear => null,
            .set => |value| value,
        };

        changes.push_slot_assume_capacity().* = .{ .estimate_minutes = minutes };
    }

    if (arguments.labels) |sources| {
        if (!names_parse(text, sources, collection.names)) return false;

        changes.push_slot_assume_capacity().* = .{ .labels = collection.names.slice() };
    }

    if (arguments.parent) |raw| {
        const choice = clearable_key(collection, raw.text) orelse return false;

        const parent: ?IssueKey = switch (choice) {
            .clear => null,
            .set => |key| key,
        };

        changes.push_slot_assume_capacity().* = .{ .parent = parent };
    }

    if (arguments.blocked_by) |sources| {
        if (!keys_parse(text, sources, collection.keys)) return false;

        changes.push_slot_assume_capacity().* = .{ .blocked_by = collection.keys.slice() };
    }

    return true;
}

fn ClearableType(comptime T: type) type {
    return union(enum) {
        clear,
        set: T,
    };
}

fn clearable_estimate(collection: *const Collection, raw: []const u8) ?ClearableType(f64) {
    assert(raw.len > 0);
    assert(raw.len <= limits.text_bytes_max);

    var source: ?[]const u8 = undefined;

    json.decode(?[]const u8, collection.region, raw, &source, .{ .diagnostic = null }) catch {
        _ = refuse(collection.text, &.{"Estimate is a string such as 1.5h, or null to clear it."});

        return null;
    };

    const value = source orelse return .clear;
    const minutes = estimate_parse(collection.text, value) orelse return null;

    assert(estimate.is_valid_number(minutes));

    return .{ .set = minutes };
}

fn clearable_key(collection: *const Collection, raw: []const u8) ?ClearableType(IssueKey) {
    assert(raw.len > 0);
    assert(raw.len <= limits.text_bytes_max);

    var source: ?[]const u8 = undefined;

    json.decode(?[]const u8, collection.region, raw, &source, .{ .diagnostic = null }) catch {
        _ = refuse(collection.text, &.{"Parent is an issue key, or null to clear it."});

        return null;
    };

    const value = source orelse return .clear;
    const key = key_parse(collection.text, value) orelse return null;

    assert(key.length > 0);

    return .{ .set = key };
}

fn issue_get(comptime Tracker: type, request: *const RequestType(Tracker)) Outcome {
    assert(request.tool == .issue_get);
    assert(request.now_ms > 0);

    var arguments: KeyArguments = undefined;

    const parsed = arguments_decode(Tracker, KeyArguments, request, &arguments);

    if (!parsed) return .refused;

    const key = key_parse(request.text, arguments.key) orelse return .refused;
    const tracker = request.store.tracker;

    const slot = tracker.issues.find(&key) orelse {
        return refuse(request.text, &.{ key.slice(), " does not exist." });
    };

    const text = request.text;
    const issue = tracker.issues.get(slot);

    line_write(Tracker, tracker, text, slot);
    put(text, "\nCreated ");
    date_write(text, issue.created_ms);

    if (creator_of(Tracker, tracker, slot)) |actor| {
        put(text, " by ");
        put(text, actor.slice());
    }

    put(text, "; updated ");
    date_write(text, issue.updated_ms);

    if (issue.closed_ms) |closed_ms| {
        put(text, "; closed ");
        date_write(text, closed_ms);
    }

    put(text, ".");
    relations_write(Tracker, tracker, text, slot);
    put(text, "\n\n");
    put(text, if (issue.description.count() == 0) "No description." else issue.description.slice());
    comments_write(Tracker, tracker, text, slot);

    return .accepted;
}

fn creator_of(comptime Tracker: type, tracker: *const Tracker, slot: Slot) ?Actor {
    assert(tracker.issues.is_live(slot));
    assert(tracker.history.events.count <= Tracker.History.event_count_max);

    for (tracker.history.events.slice()) |*event| {
        if (event.issue != slot) continue;
        if (event.kind == .created) return event.actor;
    }

    return null;
}

fn relations_write(comptime Tracker: type, tracker: *const Tracker, text: *Text, slot: Slot) void {
    assert(tracker.issues.is_live(slot));
    assert(keys_shown_max > 0);

    var children: u32 = 0;
    var blocked: u32 = 0;

    for (tracker.issues.slice()) |other| {
        const issue = tracker.issues.get(other);

        if (issue.parent == slot) {
            children += 1;

            if (children <= keys_shown_max) {
                put(text, if (children == 1) "\nSub-issues: " else ", ");
                put(text, issue.key.slice());
            }
        }
    }

    more_write(text, children);

    for (tracker.issues.slice()) |other| {
        const issue = tracker.issues.get(other);

        if (issue.has_blocker(slot)) {
            blocked += 1;

            if (blocked <= keys_shown_max) {
                put(text, if (blocked == 1) "\nBlocks: " else ", ");
                put(text, issue.key.slice());
            }
        }
    }

    more_write(text, blocked);
}

fn more_write(text: *Text, count: u32) void {
    assert(text.count() > 0);
    assert(count <= limits.issue_count_max);

    if (count <= keys_shown_max) return;

    text.print(", and {d} more", .{count - keys_shown_max}) catch unreachable;
}

fn comments_write(comptime Tracker: type, tracker: *const Tracker, text: *Text, slot: Slot) void {
    assert(tracker.issues.is_live(slot));
    assert(comments_shown_max > 0);

    const total = tracker.history.comment_count_of(slot);

    if (total == 0) return;

    text.print("\n\nComments ({d}", .{total}) catch unreachable;

    if (total > comments_shown_max) text.print(
        ", the last {d}",
        .{comments_shown_max},
    ) catch unreachable;

    put(text, "):");

    var seen: u32 = 0;

    for (tracker.history.comments.slice()) |*comment| {
        if (comment.issue != slot) continue;

        seen += 1;

        if (seen + comments_shown_max <= total) continue;

        put(text, "\n");
        put(text, comment.actor.slice());
        put(text, " at ");
        date_write(text, comment.created_ms);
        put(text, ": ");
        put(text, tracker.history.comment_body(comment));
    }

    assert(seen == total);
}

fn projects_list(comptime Tracker: type, request: *const RequestType(Tracker)) Outcome {
    assert(request.tool == .projects_list);
    assert(request.now_ms > 0);

    var arguments: NoArguments = .{};

    const parsed = arguments_decode(Tracker, NoArguments, request, &arguments);

    if (!parsed) return .refused;

    const tracker = request.store.tracker;
    const text = request.text;

    if (tracker.projects.count == 0) {
        put(text, "No projects yet; create one with project_create.");

        return .accepted;
    }

    for (tracker.projects.slice(), 0..) |*project, index| {
        var open: u32 = 0;
        var closed: u32 = 0;

        for (tracker.issues.slice()) |slot| {
            const issue = tracker.issues.get(slot);

            if (!issue.project.eql(project.key.slice())) continue;

            if (issue.status.is_closed()) {
                closed += 1;
            } else {
                open += 1;
            }
        }

        if (index > 0) put(text, "\n");

        text.print("{s} {s}: {d} open, {d} closed", .{
            project.key.slice(),
            project.name.slice(),
            open,
            closed,
        }) catch unreachable;
    }

    put(text, "\nLabels: ");

    if (tracker.labels.count == 0) put(text, "none");

    for (tracker.labels.slice(), 0..) |*label, index| {
        if (index > 0) put(text, ", ");

        put(text, label.name.slice());
    }

    return .accepted;
}

const Filter = union(enum) {
    all,
    closed,
    open,
    status: Issue.Status,
};

fn filter_parse(text: *Text, source: ?[]const u8) ?Filter {
    if (source) |value| assert(value.len <= limits.text_bytes_max);
    assert(text.count() <= text_bytes_max);
    const value = source orelse return .open;

    if (std.mem.eql(u8, value, "all")) return .all;
    if (std.mem.eql(u8, value, "closed")) return .closed;
    if (std.mem.eql(u8, value, "open")) return .open;
    if (std.meta.stringToEnum(Issue.Status, value)) |status| return .{ .status = status };

    _ = refuse(text, &.{filter_message});

    return null;
}

fn is_filtered(filter: Filter, status: Issue.Status) bool {
    assert(status_rank(status) < status_display.len);

    if (filter == .status) assert(status_rank(filter.status) < status_display.len);

    return switch (filter) {
        .all => true,
        .closed => status.is_closed(),
        .open => !status.is_closed(),
        .status => |wanted| status == wanted,
    };
}

const Query = struct {
    filter: Filter,
    label: ?Label.Name,
    limit: u32,
    project: ?ProjectKey,
    text: []const u8,
};

fn issues_list(comptime Tracker: type, request: *const RequestType(Tracker)) Outcome {
    assert(request.tool == .issues_list);
    assert(request.now_ms > 0);

    var arguments: ListArguments = undefined;

    const parsed = arguments_decode(Tracker, ListArguments, request, &arguments);

    if (!parsed) return .refused;

    const tracker = request.store.tracker;
    const query = query_of(Tracker, tracker, request.text, &arguments) orelse return .refused;

    var matches: bounded.ArrayType(Slot, Tracker.Issues.capacity_max) = undefined;

    matches.count = 0;

    for (tracker.issues.slice()) |slot| {
        const issue = tracker.issues.get(slot);

        if (!is_filtered(query.filter, issue.status)) continue;

        if (query.label) |*name| {
            if (!issue.has_label(name)) continue;
        }

        if (query.project) |*key| {
            if (!issue.project.eql(key.slice())) continue;
        }

        if (!is_query_match(issue, query.text)) continue;

        matches.push_slot_assume_capacity().* = slot;
    }

    list_write(Tracker, tracker, request.text, matches.slice_mutable(), query.limit);

    return .accepted;
}

fn query_of(
    comptime Tracker: type,
    tracker: *const Tracker,
    text: *Text,
    arguments: *const ListArguments,
) ?Query {
    assert(tracker.projects.count <= limits.project_count_max);
    assert(text.count() == 0);

    const limit = arguments.limit orelse list_count_default;

    if (limit == 0) return refused_query(text, "Limit is between 1 and 200.");
    if (limit > list_count_max) return refused_query(text, "Limit is between 1 and 200.");

    const filter = filter_parse(text, arguments.status) orelse return null;

    var label: ?Label.Name = null;
    var project: ?ProjectKey = null;

    if (arguments.label) |source| {
        const name = label_parse(text, source) orelse return null;

        if (tracker.label_index(&name) == null) {
            _ = refuse(text, &.{ "Label ", name.slice(), " does not exist." });

            return null;
        }

        label = name;
    }

    if (arguments.project) |source| {
        const key = project_parse(text, source) orelse return null;

        if (tracker.project_index(&key) == null) {
            _ = refuse(text, &.{ "Project ", key.slice(), " does not exist." });

            return null;
        }

        project = key;
    }

    const query = std.mem.trim(u8, arguments.query orelse "", " ");

    if (query.len > limits.input_length_max) {
        return refused_query(text, "Query is at most 256 bytes.");
    }

    return .{ .filter = filter, .label = label, .limit = limit, .project = project, .text = query };
}

fn refused_query(text: *Text, message: []const u8) ?Query {
    assert(message.len > 0);
    assert(message[message.len - 1] == '.');

    _ = refuse(text, &.{message});

    return null;
}

fn list_write(
    comptime Tracker: type,
    tracker: *const Tracker,
    text: *Text,
    slots: []Slot,
    limit: u32,
) void {
    assert(slots.len <= Tracker.Issues.capacity_max);
    assert(limit > 0);
    assert(limit <= list_count_max);

    if (slots.len == 0) {
        put(text, "No issues match.");

        return;
    }

    std.mem.sort(Slot, slots, tracker, issue_before(Tracker));

    const shown = @min(slots.len, limit);

    for (slots[0..shown], 0..) |slot, index| {
        if (index > 0) put(text, "\n");

        line_write(Tracker, tracker, text, slot);
    }

    if (shown < slots.len) {
        text.print("\nShowing {d} of {d}; narrow with label, project, status, or query.", .{
            shown,
            slots.len,
        }) catch unreachable;
    }
}

fn issue_before(comptime Tracker: type) fn (*const Tracker, Slot, Slot) bool {
    return struct {
        fn before(tracker: *const Tracker, left_slot: Slot, right_slot: Slot) bool {
            assert(tracker.issues.is_live(left_slot));
            assert(tracker.issues.is_live(right_slot));
            const left = tracker.issues.get(left_slot);
            const right = tracker.issues.get(right_slot);
            const left_rank = status_rank(left.status);
            const right_rank = status_rank(right.status);

            if (left_rank != right_rank) return left_rank < right_rank;

            const left_closed = left.closed_ms orelse 0;
            const right_closed = right.closed_ms orelse 0;

            if (left_closed != right_closed) return left_closed > right_closed;

            if (left.priority != right.priority) {
                return @backingInt(left.priority) < @backingInt(right.priority);
            }

            if (left.updated_ms != right.updated_ms) return left.updated_ms > right.updated_ms;

            const order = std.mem.order(u8, left.project.slice(), right.project.slice());

            if (order != .eq) return order == .lt;
            return left.number > right.number;
        }
    }.before;
}

fn status_rank(status: Issue.Status) u32 {
    const position = std.mem.findScalar(Issue.Status, &status_display, status) orelse unreachable;
    const rank: u32 = @intCast(position);

    assert(rank < status_display.len);
    assert(status_display[rank] == status);

    return rank;
}

fn is_query_match(issue: *const Issue, query: []const u8) bool {
    assert(query.len <= limits.input_length_max);
    assert(issue.number >= 1);

    if (query.len == 0) return true;
    if (std.ascii.findIgnoreCase(issue.key.slice(), query) != null) return true;
    if (std.ascii.findIgnoreCase(issue.title.slice(), query) != null) return true;

    for (issue.labels.slice()) |*label| {
        if (std.ascii.findIgnoreCase(label.slice(), query) != null) return true;
    }

    return false;
}

pub fn line_write(comptime Tracker: type, tracker: *const Tracker, text: *Text, slot: Slot) void {
    assert(tracker.issues.is_live(slot));
    assert(text.count() + 1024 <= text_bytes_max);

    const issue = tracker.issues.get(slot);

    put(text, issue.key.slice());
    put(text, " | ");
    put(text, @tagName(issue.status));
    put(text, " | ");
    put(text, @tagName(issue.priority));

    if (issue.estimate_minutes) |minutes| {
        const formatted = estimate.format(minutes);

        put(text, " | ");
        put(text, formatted.slice());
    }

    put(text, " | ");
    put(text, issue.title.slice());

    for (issue.labels.slice(), 0..) |*label, index| {
        put(text, if (index == 0) " | labels: " else ", ");
        put(text, label.slice());
    }

    if (issue.parent) |parent| {
        put(text, " | parent: ");
        put(text, tracker.key_of(parent).slice());
    }

    for (issue.blocked_by.slice(), 0..) |blocker, index| {
        put(text, if (index == 0) " | blocked by: " else ", ");
        put(text, tracker.key_of(blocker).slice());
    }
}

fn date_write(text: *Text, at_ms: u64) void {
    assert(at_ms < std.math.maxInt(u63));
    assert(text.count() + 32 <= text_bytes_max);

    const seconds: std.time.epoch.EpochSeconds = .{ .secs = @divFloor(at_ms, 1000) };
    const day = seconds.getEpochDay().calculateYearDay();
    const month = day.calculateMonthDay();
    const clock = seconds.getDaySeconds();

    text.print("{d}-{d:0>2}-{d:0>2}T{d:0>2}:{d:0>2}Z", .{
        day.year,
        month.month.numeric(),
        month.day_index + 1,
        clock.getHoursIntoDay(),
        clock.getMinutesIntoHour(),
    }) catch unreachable;
}

pub const definitions = @embedFile("definitions.json");

const TrackerTest = tracker_module.TrackerType(.{
    .change_count_max = 64,
    .comment_count_max = 8,
    .comment_text_bytes_max = 256,
    .event_count_max = 64,
    .issue_count_max = 8,
});

fn test_apply(tracker: *TrackerTest, at_ms: u64, operation: Operation) !void {
    assert(at_ms > 0);
    assert(tracker.issues.count() <= TrackerTest.Issues.capacity_max);

    if (tracker.check(&operation) != .accepted) return error.Refused;

    const command: operation_module.Command = .{
        .actor = .self,
        .at_ms = at_ms,
        .operation = operation,
    };

    _ = tracker.apply(&command);
}

fn test_close(key: []const u8) Operation {
    assert(key.len > 0);
    assert(key.len <= limits.issue_key_bytes_max);

    const issue = IssueKey.parse(key) orelse unreachable;
    return .{ .issue_change = .{ .change = .{ .status = .done }, .issue = issue } };
}

fn test_create(title: []const u8, priority: Issue.Priority) Operation {
    assert(title.len > 0);
    assert(title.len <= limits.title_bytes_max);

    return .{ .issue_create = .{
        .blocked_by = &.{},
        .description = "",
        .estimate_minutes = null,
        .labels = &.{},
        .parent = null,
        .priority = priority,
        .project = ProjectKey.parse("WEB") orelse unreachable,
        .status = .todo,
        .title = title,
    } };
}

const Definition = struct {
    name: []const u8,
};

test "the definitions describe each tool once, in the order of the enum" {
    const parsed = try std.json.parseFromSlice(
        []const Definition,
        testing.allocator,
        definitions,
        .{
            .allocate = .alloc_always,
            .duplicate_field_behavior = .@"error",
            .ignore_unknown_fields = true,
            .max_value_len = null,
            .parse_numbers = true,
        },
    );

    defer parsed.deinit();

    const tags = std.enums.values(Tool);

    try testing.expectEqual(tags.len, parsed.value.len);

    for (tags, parsed.value) |tag, definition| {
        try testing.expectEqualStrings(@tagName(tag), definition.name);
    }
}

test "issues_list puts open issues first, then the most recently closed" {
    const tracker = try testing.allocator.create(TrackerTest);
    defer testing.allocator.destroy(tracker);

    const text = try testing.allocator.create(Text);
    defer testing.allocator.destroy(text);

    tracker.init();
    text.array.count = 0;

    try test_apply(tracker, 1, .{ .project_create = .{ .key = "WEB", .name = "Web App" } });
    try test_apply(tracker, 2, test_create("Retry failed uploads", .urgent));
    try test_apply(tracker, 3, test_create("Cache the avatar", .none));
    try test_apply(tracker, 4, test_create("Escape user names", .none));
    try test_apply(tracker, 5, test_close("WEB-1"));
    try test_apply(tracker, 6, test_close("WEB-2"));

    var slots: [3]Slot = undefined;

    @memcpy(&slots, tracker.issues.slice());
    list_write(TrackerTest, tracker, text, &slots, list_count_default);

    const listed = text.slice();
    const open = std.mem.find(u8, listed, "WEB-3 |") orelse return error.OpenMissing;
    const newer = std.mem.find(u8, listed, "WEB-2 |") orelse return error.NewerMissing;
    const older = std.mem.find(u8, listed, "WEB-1 |") orelse return error.OlderMissing;

    try testing.expect(open < newer);
    try testing.expect(newer < older);
}
