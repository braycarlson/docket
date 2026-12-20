const std = @import("std");
const bounded = @import("bounded");
const json = @import("json");
const Actor = @import("actor.zig").Actor;
const Change = @import("changes.zig").Change;
const history = @import("history.zig");
const Issue = @import("issue.zig").Issue;
const IssueKey = @import("key.zig").IssueKey;
const Label = @import("label.zig").Label;
const limits = @import("limits.zig");
const operation_module = @import("operation.zig");
const Problem = @import("problem.zig").Problem;
const Project = @import("project.zig").Project;
const ProjectKey = @import("key.zig").ProjectKey;

const assert = std.debug.assert;
const Command = operation_module.Command;
const Operation = operation_module.Operation;
const Slot = Issue.Slot;

pub const DecodeError = json.DecodeError;
pub const WriteError = json.Writer.Error;

pub const Decoded = struct {
    operation: Operation,
    keys: Keys,
    names: Names,

    pub const Keys = bounded.ArrayType(IssueKey, list_count_max);
    pub const Names = bounded.ArrayType(Label.Name, list_count_max);

    pub fn init(decoded: *Decoded) void {
        decoded.keys.count = 0;
        decoded.names.count = 0;

        assert(decoded.keys.slice().len == 0);
        assert(decoded.names.slice().len == 0);
    }
};

pub const list_count_max: u32 = 64;
pub const safe_integer_max: u64 = (1 << 53) - 1;

pub const options_writer: json.Writer.Options = .{
    .indent = 4,
    .layout = .compact,
    .non_finite = .refused,
    .notation = .ecmascript,
    .utf8 = .trusted,
};

const options_decode: json.DecodeOptions = .{
    .diagnostic = null,
    .unknown_members = .refused,
};

const options_kind: json.DecodeOptions = .{
    .diagnostic = null,
    .unknown_members = .ignored,
};

const Member = enum {
    actor,
    at_ms,
    body,
    closed_ms,
    created_ms,
    description,
    estimate_minutes,
    field,
    hue,
    issue,
    key,
    kind,
    message,
    name,
    number,
    priority,
    project,
    sequence,
    status,
    title,
    updated_ms,
    value_new,
    value_old,
};

const KindWire = struct {
    kind: Operation.Kind,
};

const CommentAddWire = struct {
    body: []const u8,
    issue: []const u8,
    kind: Operation.Kind,
};

const ChangeWire = struct {
    field: Operation.IssueChange.Field,
    value: json.Raw = .{ .text = "null" },
};

const IssueChangeWire = struct {
    change: ChangeWire,
    issue: []const u8,
    kind: Operation.Kind,
};

const DraftWire = struct {
    blocked_by: []const []const u8,
    description: []const u8,
    estimate_minutes: ?f64 = null,
    labels: []const []const u8,
    parent: ?[]const u8 = null,
    priority: Issue.Priority,
    project: []const u8,
    status: Issue.Status,
    title: []const u8,
};

const IssueCreateWire = struct {
    draft: DraftWire,
    kind: Operation.Kind,
};

const IssueDeleteWire = struct {
    issue: []const u8,
    kind: Operation.Kind,
};

const LabelWire = struct {
    kind: Operation.Kind,
    name: []const u8,
};

const ProjectDeleteWire = struct {
    key: []const u8,
    kind: Operation.Kind,
};

const ProjectWire = struct {
    key: []const u8,
    kind: Operation.Kind,
    name: []const u8,
};

const CommandWire = struct {
    actor: []const u8,
    at_ms: u64,
    operation: json.Raw,
};

pub fn command_decode(
    region: *json.Region,
    text: []const u8,
    decoded: *Decoded,
) DecodeError!Command {
    assert(text.len <= limits.text_bytes_max);
    assert(decoded.keys.count == 0);

    var wire: CommandWire = undefined;

    try json.decode(CommandWire, region, text, &wire, options_decode);
    try operation_decode(region, wire.operation.text, decoded);

    const actor = Actor.parse(wire.actor) orelse return error.Mismatch;
    return .{ .actor = actor, .at_ms = wire.at_ms, .operation = decoded.operation };
}

pub fn operation_decode(
    region: *json.Region,
    text: []const u8,
    decoded: *Decoded,
) DecodeError!void {
    assert(text.len <= limits.text_bytes_max);
    assert(decoded.names.count == 0);

    var peek: KindWire = undefined;

    try json.decode(KindWire, region, text, &peek, options_kind);

    decoded.operation = switch (peek.kind) {
        .comment_add => .{ .comment_add = try comment_add_decode(region, text) },
        .issue_change => .{ .issue_change = try issue_change_decode(region, text, decoded) },
        .issue_create => .{ .issue_create = try issue_create_decode(region, text, decoded) },
        .issue_delete => .{ .issue_delete = try issue_delete_decode(region, text) },
        .label_create => .{ .label_create = (try label_decode(region, text)).name },
        .label_delete => .{ .label_delete = try name_of((try label_decode(region, text)).name) },
        .project_create => .{ .project_create = try project_create_decode(region, text) },
        .project_delete => .{ .project_delete = try project_delete_decode(region, text) },
        .project_rename => .{ .project_rename = try project_rename_decode(region, text) },
    };

    assert(std.meta.activeTag(decoded.operation) == peek.kind);
}

fn comment_add_decode(region: *json.Region, text: []const u8) DecodeError!Operation.CommentAdd {
    assert(text.len <= limits.text_bytes_max);
    assert(region.used <= region.top);

    var wire: CommentAddWire = undefined;

    try json.decode(CommentAddWire, region, text, &wire, options_decode);

    return .{ .body = wire.body, .issue = try key_of(wire.issue) };
}

fn issue_change_decode(
    region: *json.Region,
    text: []const u8,
    decoded: *Decoded,
) DecodeError!Operation.IssueEdit {
    assert(text.len <= limits.text_bytes_max);
    assert(decoded.keys.count == 0);

    var wire: IssueChangeWire = undefined;

    try json.decode(IssueChangeWire, region, text, &wire, options_decode);

    const value = wire.change.value.text;

    const change: Operation.IssueChange = switch (wire.change.field) {
        .blocked_by => .{ .blocked_by = try keys_decode(region, value, decoded) },
        .description => .{ .description = try value_decode([]const u8, region, value) },
        .estimate_minutes => .{ .estimate_minutes = try value_decode(?f64, region, value) },
        .labels => .{ .labels = try names_decode(region, value, decoded) },
        .parent => parent: {
            const parent = try value_decode(?[]const u8, region, value);
            break :parent .{ .parent = if (parent) |found| try key_of(found) else null };
        },
        .priority => .{ .priority = try value_decode(Issue.Priority, region, value) },
        .status => .{ .status = try value_decode(Issue.Status, region, value) },
        .title => .{ .title = try value_decode([]const u8, region, value) },
    };

    return .{ .change = change, .issue = try key_of(wire.issue) };
}

fn issue_create_decode(
    region: *json.Region,
    text: []const u8,
    decoded: *Decoded,
) DecodeError!Operation.Draft {
    assert(text.len <= limits.text_bytes_max);
    assert(decoded.keys.count == 0);

    var wire: IssueCreateWire = undefined;

    try json.decode(IssueCreateWire, region, text, &wire, options_decode);

    const draft = &wire.draft;

    return .{
        .blocked_by = try keys_convert(draft.blocked_by, decoded),
        .description = draft.description,
        .estimate_minutes = draft.estimate_minutes,
        .labels = try names_convert(draft.labels, decoded),
        .parent = if (draft.parent) |found| try key_of(found) else null,
        .priority = draft.priority,
        .project = ProjectKey.parse(draft.project) orelse return error.Mismatch,
        .status = draft.status,
        .title = draft.title,
    };
}

fn issue_delete_decode(region: *json.Region, text: []const u8) DecodeError!IssueKey {
    assert(text.len <= limits.text_bytes_max);
    assert(region.used <= region.top);

    var wire: IssueDeleteWire = undefined;

    try json.decode(IssueDeleteWire, region, text, &wire, options_decode);

    return key_of(wire.issue);
}

fn label_decode(region: *json.Region, text: []const u8) DecodeError!LabelWire {
    assert(text.len <= limits.text_bytes_max);
    assert(region.used <= region.top);

    var wire: LabelWire = undefined;

    try json.decode(LabelWire, region, text, &wire, options_decode);

    if (wire.name.len > limits.input_length_max) return error.Mismatch;
    return wire;
}

fn project_create_decode(
    region: *json.Region,
    text: []const u8,
) DecodeError!Operation.ProjectDraft {
    assert(text.len <= limits.text_bytes_max);
    assert(region.used <= region.top);

    var wire: ProjectWire = undefined;

    try json.decode(ProjectWire, region, text, &wire, options_decode);

    if (wire.key.len > limits.input_length_max) return error.Mismatch;
    return .{ .key = wire.key, .name = wire.name };
}

fn project_delete_decode(region: *json.Region, text: []const u8) DecodeError!ProjectKey {
    assert(text.len <= limits.text_bytes_max);
    assert(region.used <= region.top);

    var wire: ProjectDeleteWire = undefined;

    try json.decode(ProjectDeleteWire, region, text, &wire, options_decode);

    return ProjectKey.parse(wire.key) orelse error.Mismatch;
}

fn project_rename_decode(
    region: *json.Region,
    text: []const u8,
) DecodeError!Operation.ProjectRename {
    assert(text.len <= limits.text_bytes_max);
    assert(region.used <= region.top);

    var wire: ProjectWire = undefined;

    try json.decode(ProjectWire, region, text, &wire, options_decode);

    const key = ProjectKey.parse(wire.key) orelse return error.Mismatch;
    return .{ .key = key, .name = wire.name };
}

fn value_decode(comptime T: type, region: *json.Region, text: []const u8) DecodeError!T {
    assert(text.len <= limits.text_bytes_max);
    assert(region.used <= region.top);

    var value: T = undefined;

    try json.decode(T, region, text, &value, options_decode);

    return value;
}

fn keys_decode(
    region: *json.Region,
    text: []const u8,
    decoded: *Decoded,
) DecodeError![]const IssueKey {
    assert(text.len <= limits.text_bytes_max);
    assert(decoded.keys.count == 0);

    const texts = try value_decode([]const []const u8, region, text);
    return keys_convert(texts, decoded);
}

fn names_decode(
    region: *json.Region,
    text: []const u8,
    decoded: *Decoded,
) DecodeError![]const Label.Name {
    assert(text.len <= limits.text_bytes_max);
    assert(decoded.names.count == 0);

    const texts = try value_decode([]const []const u8, region, text);
    return names_convert(texts, decoded);
}

fn keys_convert(texts: []const []const u8, decoded: *Decoded) DecodeError![]const IssueKey {
    assert(texts.len <= limits.text_bytes_max);
    assert(decoded.keys.count == 0);
    assert(list_count_max > limits.issue_blocker_count_max);

    const kept = texts[0..@min(texts.len, list_count_max)];

    for (kept) |text| decoded.keys.push_slot_assume_capacity().* = try key_of(text);

    assert(decoded.keys.count == kept.len);

    return decoded.keys.slice();
}

fn names_convert(texts: []const []const u8, decoded: *Decoded) DecodeError![]const Label.Name {
    assert(texts.len <= limits.text_bytes_max);
    assert(decoded.names.count == 0);
    assert(list_count_max > limits.issue_label_count_max);

    const kept = texts[0..@min(texts.len, list_count_max)];

    for (kept) |text| decoded.names.push_slot_assume_capacity().* = try name_of(text);

    assert(decoded.names.count == kept.len);

    return decoded.names.slice();
}

fn key_of(text: []const u8) DecodeError!IssueKey {
    assert(text.len <= limits.text_bytes_max);
    assert(limits.issue_key_bytes_max > 0);

    if (text.len > limits.issue_key_bytes_max) return error.Mismatch;
    return IssueKey.parse(text) orelse error.Mismatch;
}

fn name_of(text: []const u8) DecodeError!Label.Name {
    assert(text.len <= limits.text_bytes_max);
    assert(limits.label_name_length_max > 0);

    if (text.len > limits.label_name_length_max) return error.Mismatch;
    if (!std.unicode.utf8ValidateSlice(text)) return error.Mismatch;

    return Label.Name.parse(text) orelse error.Mismatch;
}

pub fn command_write(writer: *json.Writer, command: *const Command) WriteError!void {
    assert(command.actor.length > 0);
    assert(!writer.done);

    try writer.object_begin();
    try writer.key("actor");
    try writer.string(command.actor.slice());
    try writer.key("at_ms");
    try writer.unsigned(command.at_ms);
    try writer.key("operation");
    try operation_write(writer, &command.operation);
    try writer.object_end();
}

pub fn operation_write(writer: *json.Writer, operation: *const Operation) WriteError!void {
    assert(!writer.done);
    assert(!writer.string_open);

    try writer.object_begin();

    switch (operation.*) {
        .comment_add => |*request| {
            try field_string(writer, .body, request.body);
            try field_string(writer, .issue, request.issue.slice());
        },
        .issue_change => |*edit| {
            try writer.key("change");
            try issue_change_write(writer, &edit.change);
            try field_string(writer, .issue, edit.issue.slice());
        },
        .issue_create => |*draft| {
            try writer.key("draft");
            try draft_write(writer, draft);
        },
        .issue_delete => |*key| try field_string(writer, .issue, key.slice()),
        .label_create, .label_delete => {},
        .project_create => |*draft| try field_string(writer, .key, draft.key),
        .project_delete => |*key| try field_string(writer, .key, key.slice()),
        .project_rename => |*rename| try field_string(writer, .key, rename.key.slice()),
    }

    try field_string(writer, .kind, @tagName(operation.*));

    switch (operation.*) {
        .label_create => |name| try field_string(writer, .name, name),
        .label_delete => |*name| try field_string(writer, .name, name.slice()),
        .project_create => |*draft| try field_string(writer, .name, draft.name),
        .project_rename => |*rename| try field_string(writer, .name, rename.name),
        .comment_add, .issue_change, .issue_create, .issue_delete, .project_delete => {},
    }

    try writer.object_end();
}

fn issue_change_write(writer: *json.Writer, change: *const Operation.IssueChange) WriteError!void {
    assert(!writer.done);
    assert(!writer.string_open);

    try writer.object_begin();
    try field_string(writer, .field, @tagName(change.*));
    try writer.key("value");

    switch (change.*) {
        .blocked_by => |keys| try keys_write(writer, keys),
        .description, .title => |value| try writer.string(value),
        .estimate_minutes => |minutes| try minutes_write(writer, minutes),
        .labels => |names| try names_write(writer, names),
        .parent => |parent| try key_optional_write(writer, parent),
        .priority => |priority| try writer.string(@tagName(priority)),
        .status => |status| try writer.string(@tagName(status)),
    }

    try writer.object_end();
}

fn draft_write(writer: *json.Writer, draft: *const Operation.Draft) WriteError!void {
    assert(!writer.done);
    assert(draft.title.len <= limits.text_bytes_max);

    try writer.object_begin();
    try writer.key("blocked_by");
    try keys_write(writer, draft.blocked_by);
    try field_string(writer, .description, draft.description);
    try writer.key("estimate_minutes");
    try minutes_write(writer, draft.estimate_minutes);
    try writer.key("labels");
    try names_write(writer, draft.labels);
    try writer.key("parent");
    try key_optional_write(writer, draft.parent);
    try field_string(writer, .priority, @tagName(draft.priority));
    try field_string(writer, .project, draft.project.slice());
    try field_string(writer, .status, @tagName(draft.status));
    try field_string(writer, .title, draft.title);
    try writer.object_end();
}

fn minutes_write(writer: *json.Writer, minutes: ?f64) WriteError!void {
    if (minutes) |value| assert(std.math.isFinite(value));
    assert(!writer.done);
    assert(!writer.string_open);

    const value = minutes orelse return writer.null_value();

    try writer.float(value);
}

fn keys_write(writer: *json.Writer, keys: []const IssueKey) WriteError!void {
    assert(keys.len <= list_count_max);
    assert(!writer.done);

    try writer.array_begin();

    for (keys) |*key| try writer.string(key.slice());

    try writer.array_end();
}

fn names_write(writer: *json.Writer, names: []const Label.Name) WriteError!void {
    assert(names.len <= list_count_max);
    assert(!writer.done);

    try writer.array_begin();

    for (names) |*name| try writer.string(name.slice());

    try writer.array_end();
}

fn key_optional_write(writer: *json.Writer, key: ?IssueKey) WriteError!void {
    if (key) |found| assert(found.length > 0);
    assert(!writer.done);
    assert(!writer.string_open);

    const found = key orelse return writer.null_value();

    try writer.string(found.slice());
}

fn field_string(writer: *json.Writer, member: Member, value: []const u8) WriteError!void {
    assert(value.len <= limits.text_bytes_max);
    assert(!writer.done);

    try writer.key(@tagName(member));
    try writer.string(value);
}

fn field_unsigned(writer: *json.Writer, member: Member, value: u64) WriteError!void {
    assert(value <= safe_integer_max);
    assert(!writer.done);

    try writer.key(@tagName(member));
    try writer.unsigned(value);
}

fn field_optional(writer: *json.Writer, member: Member, value: ?u64) WriteError!void {
    if (value) |found| assert(found <= safe_integer_max);
    assert(!writer.done);

    try writer.key(@tagName(member));

    const found = value orelse return writer.null_value();

    try writer.unsigned(found);
}

pub fn issue_write(
    comptime Tracker: type,
    tracker: *const Tracker,
    writer: *json.Writer,
    slot: Slot,
) WriteError!void {
    assert(tracker.issues.is_live(slot));
    assert(!writer.done);

    const issue = tracker.issues.get(slot);

    try writer.object_begin();
    try writer.key("blocked_by");
    try writer.array_begin();

    for (issue.blocked_by.slice()) |blocker| try writer.string(tracker.key_of(blocker).slice());

    try writer.array_end();
    try field_optional(writer, .closed_ms, issue.closed_ms);
    try field_unsigned(writer, .created_ms, issue.created_ms);
    try field_string(writer, .description, issue.description.slice());

    try field_optional(
        writer,
        .estimate_minutes,
        if (issue.estimate_minutes) |minutes| minutes else null,
    );

    try field_string(writer, .key, issue.key.slice());
    try writer.key("labels");
    try names_write(writer, issue.labels.slice());
    try field_unsigned(writer, .number, issue.number);
    try writer.key("parent");

    if (issue.parent) |parent| {
        try writer.string(tracker.key_of(parent).slice());
    } else {
        try writer.null_value();
    }

    try field_string(writer, .priority, @tagName(issue.priority));
    try field_string(writer, .project, issue.project.slice());
    try field_string(writer, .status, @tagName(issue.status));
    try field_string(writer, .title, issue.title.slice());
    try field_unsigned(writer, .updated_ms, issue.updated_ms);
    try writer.object_end();
}

pub fn comment_write(
    comptime Tracker: type,
    tracker: *const Tracker,
    writer: *json.Writer,
    comment: *const history.Comment,
) WriteError!void {
    assert(tracker.issues.is_live(comment.issue));
    assert(comment.sequence > 0);

    try writer.object_begin();
    try field_string(writer, .actor, comment.actor.slice());
    try field_string(writer, .body, tracker.history.comment_body(comment));
    try field_unsigned(writer, .created_ms, comment.created_ms);
    try field_string(writer, .issue, tracker.key_of(comment.issue).slice());
    try field_unsigned(writer, .sequence, comment.sequence);
    try writer.object_end();
}

pub fn event_write(
    comptime Tracker: type,
    tracker: *const Tracker,
    writer: *json.Writer,
    event: *const history.Event,
) WriteError!void {
    assert(tracker.issues.is_live(event.issue));
    assert(event.sequence > 0);

    try writer.object_begin();
    try field_string(writer, .actor, event.actor.slice());
    try field_unsigned(writer, .at_ms, event.at_ms);
    try field_string(writer, .issue, tracker.key_of(event.issue).slice());
    try field_string(writer, .kind, @tagName(event.kind));
    try field_unsigned(writer, .sequence, event.sequence);
    try field_string(writer, .value_new, tracker.history.event_value(event.value_new));
    try field_string(writer, .value_old, tracker.history.event_value(event.value_old));
    try writer.object_end();
}

pub fn label_write(writer: *json.Writer, label: *const Label) WriteError!void {
    assert(label.name.length > 0);
    assert(!writer.done);

    try writer.object_begin();
    try field_string(writer, .hue, @tagName(label.hue));
    try field_string(writer, .name, label.name.slice());
    try writer.object_end();
}

pub fn project_write(writer: *json.Writer, project: *const Project) WriteError!void {
    assert(project.key.length > 0);
    assert(project.number_next >= 1);

    try writer.object_begin();
    try field_unsigned(writer, .created_ms, project.created_ms);
    try field_string(writer, .key, project.key.slice());
    try field_string(writer, .name, project.name.slice());
    try writer.object_end();
}

pub fn snapshot_write(
    comptime Tracker: type,
    tracker: *const Tracker,
    writer: *json.Writer,
) WriteError!void {
    assert(tracker.issues.count() <= Tracker.Issues.capacity_max);
    assert(!writer.done);

    try writer.object_begin();
    try writer.key("issues");
    try writer.array_begin();

    for (tracker.issues.slice()) |slot| try issue_write(Tracker, tracker, writer, slot);

    try writer.array_end();
    try writer.key("labels");
    try writer.array_begin();

    for (tracker.labels.slice()) |*label| try label_write(writer, label);

    try writer.array_end();
    try writer.key("projects");
    try writer.array_begin();

    for (tracker.projects.slice()) |*project| try project_write(writer, project);

    try writer.array_end();
    try field_unsigned(writer, .sequence, tracker.changes.sequence);
    try writer.object_end();
}

pub fn detail_write(
    comptime Tracker: type,
    tracker: *const Tracker,
    writer: *json.Writer,
    slot: Slot,
) WriteError!void {
    assert(tracker.issues.is_live(slot));
    assert(!writer.done);

    try writer.object_begin();
    try writer.key("comments");
    try writer.array_begin();

    for (tracker.history.comments.slice()) |*comment| {
        if (comment.issue == slot) try comment_write(Tracker, tracker, writer, comment);
    }

    try writer.array_end();
    try writer.key("events");
    try writer.array_begin();

    for (tracker.history.events.slice()) |*event| {
        if (event.issue == slot) try event_write(Tracker, tracker, writer, event);
    }

    try writer.array_end();
    try writer.key("issue");
    try issue_write(Tracker, tracker, writer, slot);
    try writer.object_end();
}

pub fn problem_write(writer: *json.Writer, problem: *const Problem) WriteError!void {
    assert(problem.length > 0);
    assert(!writer.done);

    try writer.object_begin();
    try writer.key("ok");
    try writer.boolean(false);
    try writer.key("problem");
    try writer.object_begin();
    try field_string(writer, .field, @tagName(problem.field));
    try field_string(writer, .message, problem.message());
    try writer.object_end();
    try writer.object_end();
}

pub fn change_is_live(comptime Tracker: type, tracker: *const Tracker, change: *const Change) bool {
    assert(change.sequence > 0);
    assert(change.sequence <= tracker.changes.sequence);

    return switch (change.subject) {
        .comment_added => |sequence| tracker.history.comment_find(sequence) != null,
        .issue_saved => |*key| tracker.issues.find(key) != null,
        .label_saved => |*name| tracker.label_index(name) != null,
        .project_saved => |*key| tracker.project_index(key) != null,
        .issue_deleted, .label_deleted, .project_deleted => true,
    };
}

pub fn change_write(
    comptime Tracker: type,
    tracker: *const Tracker,
    writer: *json.Writer,
    change: *const Change,
) WriteError!void {
    assert(change_is_live(Tracker, tracker, change));
    assert(!writer.done);

    try writer.object_begin();

    switch (change.subject) {
        .comment_added => |sequence| {
            try writer.key("comment");
            try comment_write(Tracker, tracker, writer, tracker.history.comment_find(sequence).?);
        },
        .issue_deleted => |*key| try field_string(writer, .key, key.slice()),
        .issue_saved => |*key| {
            try writer.key("issue");
            try issue_write(Tracker, tracker, writer, tracker.issues.find(key).?);
        },
        .label_deleted, .label_saved, .project_saved => {},
        .project_deleted => |*key| try field_string(writer, .key, key.slice()),
    }

    try field_string(writer, .kind, @tagName(change.subject));

    switch (change.subject) {
        .label_deleted => |*name| try field_string(writer, .name, name.slice()),
        .label_saved => |*name| {
            try writer.key("label");
            try label_write(writer, tracker.labels.get(tracker.label_index(name).?));
        },
        .project_saved => |*key| {
            try writer.key("project");
            try project_write(writer, tracker.projects.get(tracker.project_index(key).?));
        },
        .comment_added, .issue_deleted, .issue_saved, .project_deleted => {},
    }

    try field_unsigned(writer, .sequence, change.sequence);
    try writer.object_end();
}

test "an operation may omit an optional member, which decodes as null" {
    const Fixture = struct {
        var decoded: Decoded = undefined;
        var region_buffer: [64 * 1024]u8 align(16) = undefined;
    };

    const draft =
        \\{"draft":{"blocked_by":[],"description":"","labels":[],"priority":"none",
        \\"project":"WEB","status":"todo","title":"Retry failed uploads"},
        \\"kind":"issue_create"}
    ;

    const cleared =
        \\{"change":{"field":"parent"},"issue":"WEB-1","kind":"issue_change"}
    ;

    var region: json.Region = .init(&Fixture.region_buffer);

    Fixture.decoded.init();
    try operation_decode(&region, draft, &Fixture.decoded);

    const created = &Fixture.decoded.operation.issue_create;

    try std.testing.expectEqual(@as(?f64, null), created.estimate_minutes);
    try std.testing.expectEqual(@as(?IssueKey, null), created.parent);

    region.reset();
    Fixture.decoded.init();
    try operation_decode(&region, cleared, &Fixture.decoded);

    const change = &Fixture.decoded.operation.issue_change.change;

    try std.testing.expectEqual(@as(?IssueKey, null), change.parent);
}

test "an omitted change value takes the default and an unknown member is refused" {
    const Fixture = struct {
        var decoded: Decoded = undefined;
        var region_buffer: [64 * 1024]u8 align(16) = undefined;
    };

    const untitled =
        \\{"change":{"field":"title"},"issue":"WEB-1","kind":"issue_change"}
    ;

    const extra =
        \\{"change":{"field":"parent","value":null,"extra":1},"issue":"WEB-1",
        \\"kind":"issue_change"}
    ;

    var region: json.Region = .init(&Fixture.region_buffer);

    Fixture.decoded.init();
    try operation_decode(&region, untitled, &Fixture.decoded);
    try std.testing.expectEqualStrings("", Fixture.decoded.operation.issue_change.change.title);

    region.reset();
    Fixture.decoded.init();

    const refused = operation_decode(&region, extra, &Fixture.decoded);

    try std.testing.expectError(error.MemberUnknown, refused);
}

test "a list longer than the wire holds keeps enough entries for the rules to refuse it" {
    const Fixture = struct {
        var decoded: Decoded = undefined;
        var region_buffer: [64 * 1024]u8 align(16) = undefined;
        var text: [8 * 1024]u8 = undefined;
    };

    var sink: std.Io.Writer = .fixed(&Fixture.text);

    try sink.writeAll("{\"change\":{\"field\":\"blocked_by\",\"value\":[");

    for (0..list_count_max + 6) |index| {
        if (index > 0) try sink.writeAll(",");

        try sink.print("\"WEB-{d}\"", .{index + 1});
    }

    try sink.writeAll("]},\"issue\":\"WEB-1\",\"kind\":\"issue_change\"}");

    var region: json.Region = .init(&Fixture.region_buffer);

    Fixture.decoded.init();
    try operation_decode(&region, sink.buffered(), &Fixture.decoded);

    const blockers = Fixture.decoded.operation.issue_change.change.blocked_by;

    try std.testing.expectEqual(list_count_max, blockers.len);
    try std.testing.expect(blockers.len > limits.issue_blocker_count_max);
}
