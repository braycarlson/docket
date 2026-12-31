const std = @import("std");
const celeste = @import("celeste");
const json = @import("json");
const Actor = @import("actor.zig").Actor;
const Issue = @import("issue.zig").Issue;
const IssueKey = @import("key.zig").IssueKey;
const journal_module = @import("journal.zig");
const limits = @import("limits.zig");
const operation_module = @import("operation.zig");
const ProjectKey = @import("key.zig").ProjectKey;
const store_module = @import("store.zig");
const tracker_module = @import("tracker.zig");
const wire = @import("wire.zig");

const assert = std.debug.assert;
const Command = operation_module.Command;
const Commit = store_module.Commit;
const Context = celeste.ContextType(@This());
const Journal = journal_module.Journal;
const Operation = operation_module.Operation;
const Recovery = store_module.Recovery;
const Store = store_module.StoreType(Tracker);

pub const Always = enum {
    every_valid_operation_is_accepted,
};

pub const Sometimes = enum {
    a_commit_failed_under_a_fault,
    the_journal_held_a_write_after_the_power_cut,
};

const Tracker = tracker_module.TrackerType(.{
    .change_count_max = 64,
    .comment_count_max = writes_max,
    .comment_text_bytes_max = writes_max * identifier_bytes,
    .event_count_max = writes_max,
    .issue_count_max = writes_max,
});

const Program = struct {
    decoded: wire.Decoded,
    journal: Journal,
    mutex: std.Io.Mutex,
    region: [store_module.region_bytes_max]u8 align(16),
    store: Store,
    tracker: Tracker,
    window: [journal_module.record_bytes_max]u8,
};

const actor = Actor.of("simulation");
const anchor_title = "Anchor for comments";
const directory_path = "/var/lib/docket";
const identifier_bytes: u32 = @sizeOf(celeste.Identifier);
const journal_name = "docket.journal";
const project_name = "Simulation";
const project_text = "SIM";
const records_setup: u64 = 2;
const threads_max: u32 = celeste.limits.threads_max;
const writes_eventually_max: u32 = 64;
const writes_max: u32 = threads_max * celeste.limits.steps_max + writes_eventually_max;

comptime {
    assert(identifier_bytes <= limits.title_length_max);
    assert(identifier_bytes <= limits.comment_length_max);
    assert(writes_max <= limits.issue_count_max);
    assert(@sizeOf(Program) <= 256 * 1024 * 1024);
}

fn command_commit(program: *Program, context: *Context, operation: *const Operation) Commit {
    program.mutex.lockUncancelable(context.io);
    defer program.mutex.unlock(context.io);

    assert(context.thread < threads_max);
    assert(program.journal.size > 0 or operation.* == .project_create);

    const milliseconds = std.Io.Clock.real.now(context.io).toMilliseconds();

    const command: Command = .{
        .actor = actor,
        .at_ms = @intCast(@max(1, milliseconds)),
        .operation = operation.*,
    };

    return program.store.commit(context.io, &command);
}

fn commit_check(context: *Context, commit: *const Commit) !void {
    assert(context.thread < threads_max);
    assert(@backingInt(commit.*) <= std.math.maxInt(u8));

    const accepted = switch (commit.*) {
        .applied, .failed => true,
        .refused, .unchanged => false,
    };

    const details: []const u8 = switch (commit.*) {
        .applied, .failed => "",
        .refused => |*problem| problem.message(),
        .unchanged => "the operation changed nothing",
    };

    try context.always(.every_valid_operation_is_accepted, accepted, details);

    if (commit.* == .failed) {
        try context.sometimes(.a_commit_failed_under_a_fault, true);

        return error.CommitFailed;
    }

    if (!accepted) return error.CommitRefused;
}

fn draft_of(title: []const u8) Operation.Draft {
    assert(title.len > 0);
    assert(title.len <= limits.title_bytes_max);

    return .{
        .blocked_by = &.{},
        .description = "",
        .estimate_minutes = null,
        .labels = &.{},
        .parent = null,
        .priority = .none,
        .project = project_key(),
        .status = .todo,
        .title = title,
    };
}

fn issue_pick(program: *Program, context: *Context) !IssueKey {
    program.mutex.lockUncancelable(context.io);
    defer program.mutex.unlock(context.io);

    assert(context.thread < threads_max);
    assert(program.tracker.issues.count() <= writes_max);

    const slots = program.tracker.issues.slice();

    assert(slots.len > 0);

    const position = try context.below(slots.len);
    return program.tracker.issues.get(slots[@intCast(position)]).key;
}

fn program_shared() *Program {
    const Static = struct {
        var program: Program = undefined;
    };

    assert(@intFromPtr(&Static.program) % 16 == 0);
    assert(@sizeOf(Program) > store_module.region_bytes_max);

    return &Static.program;
}

fn project_key() ProjectKey {
    assert(project_text.len >= limits.project_key_length_min);
    assert(project_text.len <= limits.project_key_length_max);

    return ProjectKey.parse(project_text) orelse unreachable;
}

fn status_pick(context: *Context) !Issue.Status {
    assert(context.thread < threads_max);

    const statuses = comptime std.enums.values(Issue.Status);

    assert(statuses.len > 1);

    return statuses[@intCast(try context.below(statuses.len))];
}

fn store_close(io: std.Io) void {
    const program = program_shared();

    assert(program.journal.size > 0);
    assert(program.tracker.issues.count() <= writes_max);

    program.journal.close(io);
}

fn store_open(io: std.Io) !Recovery {
    assert(directory_path[0] == '/');
    assert(journal_name.len > 0);

    const program = program_shared();
    const cwd = std.Io.Dir.cwd();

    try cwd.createDirPath(io, directory_path);

    const directory = try cwd.openDir(io, directory_path, .{
        .access_sub_paths = true,
        .follow_symlinks = true,
        .iterate = false,
    });

    defer directory.close(io);

    try program.journal.open(io, directory, journal_name);
    errdefer program.journal.close(io);

    program.tracker.init();
    program.store.init(&program.tracker, &program.journal);

    var region: json.Region = .init(&program.region);
    return program.store.recover(io, &program.window, &region, &program.decoded);
}

pub fn eventually_the_journal_accepts_a_commit(context: *Context) !void {
    assert(context.thread == 0);
    assert(program_shared().tracker.issues.count() > 0);

    return rule_issue_create(context);
}

pub fn invariant_every_acknowledged_write_survives(context: *Context) !void {
    assert(context.thread == 0);

    const program = program_shared();
    const recovery = try store_open(context.io);
    defer store_close(context.io);

    const held = recovery.records > records_setup;

    try context.sometimes(.the_journal_held_a_write_after_the_power_cut, held);

    if (recovery.dropped_bytes > 0) try context.note("the recovery dropped an unfinished record");

    const issues = &program.tracker.issues;

    for (issues.slice()) |slot| {
        const title = issues.get(slot).title.slice();

        if (celeste.identifier_valid(title)) try context.present(title);
    }

    const history = &program.tracker.history;

    for (history.comments.slice()) |*comment| {
        const body = history.comment_body(comment);

        if (celeste.identifier_valid(body)) try context.present(body);
    }

    assert(issues.count() > 0);
}

pub fn invariant_recovery_is_idempotent(context: *Context) !void {
    assert(context.thread == 0);

    const first = try store_open(context.io);

    store_close(context.io);

    const second = try store_open(context.io);
    defer store_close(context.io);

    assert(second.records <= std.math.maxInt(u32));

    if (first.records < records_setup) return error.SetupLost;
    if (second.dropped_bytes > 0) return error.RecordDropped;
    if (second.records != first.records) return error.RecordsChanged;
}

pub fn prepare(context: *Context) !void {
    assert(context.thread == 0);

    const program = program_shared();

    program.mutex = .init;

    const recovery = try store_open(context.io);

    if (recovery.records < records_setup) return error.SetupMissing;
    if (program.tracker.issues.count() == 0) return error.AnchorMissing;

    assert(!program.journal.rewind_pending);
}

pub fn rule_comment_add(context: *Context) !void {
    assert(context.thread < threads_max);

    const program = program_shared();
    const identifier = try context.identifier();
    const key = try issue_pick(program, context);
    const operation: Operation = .{ .comment_add = .{ .body = &identifier, .issue = key } };
    const commit = command_commit(program, context, &operation);

    try commit_check(context, &commit);
    try context.ack(&identifier);
}

pub fn rule_issue_create(context: *Context) !void {
    assert(context.thread < threads_max);

    const program = program_shared();
    const identifier = try context.identifier();
    const operation: Operation = .{ .issue_create = draft_of(&identifier) };
    const commit = command_commit(program, context, &operation);

    try commit_check(context, &commit);
    try context.ack(&identifier);
}

pub fn rule_issue_status_change(context: *Context) !void {
    assert(context.thread < threads_max);

    const program = program_shared();
    const key = try issue_pick(program, context);
    const status = try status_pick(context);

    const operation: Operation = .{ .issue_change = .{
        .change = .{ .status = status },
        .issue = key,
    } };

    const commit = command_commit(program, context, &operation);

    if (commit == .unchanged) return;

    try commit_check(context, &commit);
}

pub fn setup(context: *Context) !void {
    assert(context.thread == 0);

    const program = program_shared();

    program.mutex = .init;

    const recovery = try store_open(context.io);
    defer store_close(context.io);

    if (recovery.records > 0) return error.JournalNotEmpty;

    const anchor: Operation = .{ .issue_create = draft_of(anchor_title) };

    const project: Operation = .{ .project_create = .{
        .key = project_text,
        .name = project_name,
    } };

    for ([_]*const Operation{ &project, &anchor }) |operation| {
        const commit = command_commit(program, context, operation);

        if (commit != .applied) return error.SetupRefused;
    }

    assert(program.tracker.issues.count() == 1);
    assert(program.journal.size > 0);
}
