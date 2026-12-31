const std = @import("std");
const json = @import("json");
const Actor = @import("actor.zig").Actor;
const fuzz = @import("testing/fuzz.zig");
const Issue = @import("issue.zig").Issue;
const IssueKey = @import("key.zig").IssueKey;
const Label = @import("label.zig").Label;
const limits = @import("limits.zig");
const operation_module = @import("operation.zig");
const ProjectKey = @import("key.zig").ProjectKey;
const tracker_module = @import("tracker.zig");
const wire = @import("wire.zig");

const assert = std.debug.assert;
const Command = operation_module.Command;
const Operation = operation_module.Operation;

const Tracker = tracker_module.TrackerType(.{
    .change_count_max = 64,
    .comment_count_max = 24,
    .comment_text_bytes_max = 1024,
    .event_count_max = 96,
    .issue_count_max = 24,
});

const Kinds = std.EnumSet(Operation.Kind);
const actors = [_]Actor{ Actor.self, Actor.of("claude-code"), Actor.of("codex") };
const bodies = [_][]const u8{ "Reproduced on the second tab.", "", "Let me know.", "Fixed it." };
const label_texts = [_][]const u8{ "bug", "ux", "security", "Bug", "x" };
const number_max: u32 = 32;
const project_texts = [_][]const u8{ "WEB", "API", "OPS", "web", "TOOLONG" };
const region_bytes_max: u32 = 64 * 1024;
const record_bytes_max: u32 = 16 * 1024;
const render_bytes_max: u32 = 1024 * 1024;

const Choices = struct {
    valid: []const []const u8,
    invalid: []const []const u8,
};

const descriptions: Choices = .{
    .valid = &.{ "", "Steps are below.", "Two\nlines." },
    .invalid = &.{ "## Steps", "Use **bold**" },
};

const titles: Choices = .{
    .valid = &.{ "Retry failed uploads", "Cache the avatar", "Fix the parser" },
    .invalid = &.{ "Delve into caching", "", "Ends." },
};

const Pools = struct {
    keys: [wire.list_count_max]IssueKey,
    names: [wire.list_count_max]Label.Name,
};

const Fixture = struct {
    live: Tracker,
    replica: Tracker,
    region_buffer: [region_bytes_max]u8 align(16),
    record: [record_bytes_max]u8,
    decoded: wire.Decoded,
    pools: Pools,
    render_live: [render_bytes_max]u8,
    render_replica: [render_bytes_max]u8,
    at_ms: u64,
    coverage: Coverage,
};

const Coverage = struct {
    events_dropped: bool,
    issues_full: bool,
    labels_cleared: u32,
    projects_emptied: u32,
    references_cleared: u32,
};

const campaign_events_min: u32 = 10_000;

pub fn run(campaign: *const fuzz.Campaign) !void {
    assert(campaign.events_max > 0);
    assert(actors.len > 0);

    var fixture: Fixture = undefined;

    fixture.live.init();
    fixture.replica.init();
    fixture.at_ms = 1_000;

    fixture.coverage = .{
        .events_dropped = false,
        .issues_full = false,
        .labels_cleared = 0,
        .projects_emptied = 0,
        .references_cleared = 0,
    };

    var prng = std.Random.DefaultPrng.init(campaign.seed);

    const random = prng.random();
    const kinds = kinds_choose(random);

    for (0..campaign.events_max) |_| {
        const operation = operation_generate(random, &fixture.live, &fixture.pools, kinds);

        try step_run(&fixture, random, &operation);
    }

    try trackers_compare(&fixture);

    if (campaign.events_max >= campaign_events_min) try coverage_check(&fixture.coverage, kinds);
}

fn coverage_check(coverage: *const Coverage, kinds: Kinds) !void {
    assert(campaign_events_min > 0);
    assert(kinds.contains(.issue_create));

    if (!kinds.contains(.issue_delete)) {
        if (!kinds.contains(.project_delete)) try std.testing.expect(coverage.issues_full);
    }

    if (kinds.contains(.issue_change)) try std.testing.expect(coverage.events_dropped);

    if (kinds.contains(.label_create)) {
        if (kinds.contains(.label_delete)) try std.testing.expect(coverage.labels_cleared > 0);
    }

    if (kinds.contains(.issue_delete)) {
        if (kinds.contains(.issue_change)) try std.testing.expect(coverage.references_cleared > 0);
    }

    if (kinds.contains(.project_delete)) try std.testing.expect(coverage.projects_emptied > 0);
}

fn coverage_note(fixture: *Fixture, operation: *const Operation) void {
    assert(fixture.live.issues.count() <= Tracker.Issues.capacity_max);
    assert(fixture.live.labels.count <= 64);

    const tracker = &fixture.live;

    switch (operation.*) {
        .issue_delete => |*key| {
            if (is_referenced(tracker, key)) fixture.coverage.references_cleared += 1;
        },
        .label_delete => |*name| {
            for (tracker.issues.slice()) |slot| {
                if (tracker.issues.get(slot).has_label(name)) {
                    fixture.coverage.labels_cleared += 1;

                    break;
                }
            }
        },
        .comment_add, .issue_change, .issue_create, .label_create => {},
        .project_delete => |*key| {
            for (tracker.issues.slice()) |slot| {
                if (tracker.issues.get(slot).project.eql(key.slice())) {
                    fixture.coverage.projects_emptied += 1;

                    break;
                }
            }
        },
        .project_create, .project_rename => {},
    }

    if (tracker.issues.full()) fixture.coverage.issues_full = true;

    const event_count_max = Tracker.History.event_count_max;

    if (tracker.history.event_sequence > event_count_max) fixture.coverage.events_dropped = true;
}

fn is_referenced(tracker: *const Tracker, key: *const IssueKey) bool {
    assert(key.length > 0);
    assert(tracker.issues.count() <= Tracker.Issues.capacity_max);

    const target = tracker.issues.find(key) orelse return false;

    for (tracker.issues.slice()) |slot| {
        const issue = tracker.issues.get(slot);

        if (issue.parent == target) return true;
        if (issue.has_blocker(target)) return true;
    }

    return false;
}

fn kinds_choose(random: std.Random) Kinds {
    assert(std.enums.values(Operation.Kind).len == 9);
    assert(actors.len == 3);

    var kinds: Kinds = .empty;

    for (std.enums.values(Operation.Kind)) |kind| {
        if (random.uintLessThan(u8, 4) != 0) kinds.insert(kind);
    }

    kinds.insert(.issue_create);
    kinds.insert(.project_create);

    return kinds;
}

fn step_run(fixture: *Fixture, random: std.Random, operation: *const Operation) !void {
    assert(fixture.at_ms > 0);
    assert(fixture.live.changes.sequence == fixture.replica.changes.sequence);

    const sequence_before = fixture.live.changes.sequence;

    switch (fixture.live.check(operation)) {
        .accepted => {},
        .refused, .unchanged => {
            const events_before = fixture.replica.history.event_sequence;

            try std.testing.expectEqual(sequence_before, fixture.live.changes.sequence);
            try std.testing.expectEqual(events_before, fixture.live.history.event_sequence);

            return;
        },
    }

    coverage_note(fixture, operation);

    fixture.at_ms = clock_step(random, fixture.at_ms);

    const actor = actors[random.uintLessThan(u32, actors.len)];
    const command: Command = .{ .actor = actor, .at_ms = fixture.at_ms, .operation = operation.* };
    const decoded = try round_trip(fixture, &command);

    _ = fixture.live.apply(&command);
    _ = fixture.replica.apply(&decoded);

    fixture.live.invariants_check();
    fixture.replica.invariants_check();

    try std.testing.expect(fixture.live.changes.sequence > sequence_before);
}

fn clock_step(random: std.Random, at_ms: u64) u64 {
    assert(at_ms > 0);
    assert(at_ms < std.math.maxInt(u32));

    const backward = random.uintLessThan(u8, 8) == 0;
    const forward = at_ms + random.uintLessThan(u64, 2_000);
    const result = if (backward) @max(1, at_ms - @min(at_ms - 1, 500)) else forward;

    assert(result > 0);

    return result;
}

fn round_trip(fixture: *Fixture, command: *const Command) !Command {
    assert(command.actor.length > 0);
    assert(fixture.record.len == record_bytes_max);

    var sink: std.Io.Writer = .fixed(&fixture.record);
    var writer: json.Writer = .init(&sink, wire.options_writer);

    try wire.command_write(&writer, command);
    writer.finish();

    var region: json.Region = .init(&fixture.region_buffer);

    fixture.decoded.init();

    return wire.command_decode(&region, sink.buffered(), &fixture.decoded);
}

fn operation_generate(
    random: std.Random,
    tracker: *const Tracker,
    pools: *Pools,
    kinds: Kinds,
) Operation {
    assert(kinds.count() > 0);
    assert(tracker.issues.count() <= Tracker.Issues.capacity_max);

    return switch (kind_pick(random, kinds)) {
        .comment_add => .{ .comment_add = .{
            .body = pick(random, &bodies),
            .issue = key_pick(random, tracker),
        } },
        .issue_change => .{ .issue_change = .{
            .change = change_generate(random, tracker, pools),
            .issue = key_pick(random, tracker),
        } },
        .issue_create => .{ .issue_create = draft_generate(random, tracker, pools) },
        .issue_delete => .{ .issue_delete = delete_pick(random, tracker) },
        .label_create => .{ .label_create = pick(random, &label_texts) },
        .label_delete => .{ .label_delete = label_pick(random, tracker) },
        .project_create => .{ .project_create = .{
            .key = pick(random, &project_texts),
            .name = "Work",
        } },
        .project_delete => .{ .project_delete = project_pick(random) },
        .project_rename => .{ .project_rename = .{
            .key = project_pick(random),
            .name = "Renamed",
        } },
    };
}

fn kind_pick(random: std.Random, kinds: Kinds) Operation.Kind {
    assert(kinds.count() > 0);
    assert(kinds.count() <= 9);

    for (0..64) |_| {
        const kind = random.enumValue(Operation.Kind);

        if (kinds.contains(kind)) return kind;
    }

    return .issue_create;
}

fn pick(random: std.Random, texts: []const []const u8) []const u8 {
    assert(texts.len > 0);
    assert(texts.len < 64);

    return texts[random.uintLessThan(u32, @intCast(texts.len))];
}

fn pick_mostly(random: std.Random, choices: *const Choices) []const u8 {
    assert(choices.valid.len > 0);
    assert(choices.invalid.len > 0);

    if (random.uintLessThan(u8, 8) == 0) return pick(random, choices.invalid);
    return pick(random, choices.valid);
}

fn key_pick(random: std.Random, tracker: *const Tracker) IssueKey {
    assert(number_max > 1);
    assert(tracker.issues.count() <= Tracker.Issues.capacity_max);

    const slots = tracker.issues.slice();

    if (slots.len > 0) {
        if (random.uintLessThan(u8, 6) != 0) {
            const position = random.uintLessThan(u32, @intCast(slots.len));
            return tracker.issues.get(slots[position]).key;
        }
    }

    const project = project_pick(random);
    return IssueKey.init(&project, random.intRangeAtMost(u32, 1, number_max));
}

fn project_pick(random: std.Random) ProjectKey {
    assert(project_texts.len >= 3);

    const text = project_texts[random.uintLessThan(u32, 3)];
    return ProjectKey.parse(text) orelse unreachable;
}

fn name_pick(random: std.Random) Label.Name {
    assert(label_texts.len >= 3);

    const text = label_texts[random.uintLessThan(u32, 3)];
    return Label.Name.parse(text) orelse unreachable;
}

fn label_pick(random: std.Random, tracker: *const Tracker) Label.Name {
    assert(tracker.labels.count <= 64);
    assert(label_texts.len >= 3);

    const labels = tracker.labels.slice();

    if (labels.len == 0) return name_pick(random);
    if (random.uintLessThan(u8, 4) == 0) return name_pick(random);

    return labels[random.uintLessThan(u32, @intCast(labels.len))].name;
}

fn delete_pick(random: std.Random, tracker: *const Tracker) IssueKey {
    assert(tracker.issues.count() <= Tracker.Issues.capacity_max);
    assert(number_max > 1);

    if (random.boolean()) {
        for (tracker.issues.slice()) |slot| {
            const issue = tracker.issues.get(slot);

            if (issue.blocked_by.count > 0) return tracker.key_of(issue.blocked_by.get(0).*).*;
            if (issue.parent) |parent| return tracker.key_of(parent).*;
        }
    }

    return key_pick(random, tracker);
}

fn change_generate(
    random: std.Random,
    tracker: *const Tracker,
    pools: *Pools,
) Operation.IssueChange {
    assert(tracker.issues.count() <= Tracker.Issues.capacity_max);
    assert(pools.keys.len >= 4);

    const weights = [_]Operation.IssueChange.Field{
        .blocked_by,
        .blocked_by,
        .blocked_by,
        .description,
        .estimate_minutes,
        .labels,
        .labels,
        .parent,
        .parent,
        .parent,
        .priority,
        .status,
        .title,
    };

    return switch (weights[random.uintLessThan(u32, weights.len)]) {
        .blocked_by => .{ .blocked_by = keys_generate(random, tracker, pools) },
        .description => .{ .description = pick_mostly(random, &descriptions) },
        .estimate_minutes => .{ .estimate_minutes = estimate_generate(random) },
        .labels => .{ .labels = names_generate(random, tracker, pools) },
        .parent => .{ .parent = if (random.boolean()) key_pick(random, tracker) else null },
        .priority => .{ .priority = random.enumValue(Issue.Priority) },
        .status => .{ .status = random.enumValue(Issue.Status) },
        .title => .{ .title = pick_mostly(random, &titles) },
    };
}

fn draft_generate(random: std.Random, tracker: *const Tracker, pools: *Pools) Operation.Draft {
    assert(tracker.projects.count <= 64);
    assert(pools.names.len >= 4);

    const project = project_pick(random);

    return .{
        .blocked_by = keys_generate(random, tracker, pools),
        .description = pick_mostly(random, &descriptions),
        .estimate_minutes = estimate_generate(random),
        .labels = names_generate(random, tracker, pools),
        .parent = parent_maybe(random, tracker, project),
        .priority = random.enumValue(Issue.Priority),
        .project = project,
        .status = random.enumValue(Issue.Status),
        .title = pick_mostly(random, &titles),
    };
}

fn parent_maybe(random: std.Random, tracker: *const Tracker, project: ProjectKey) ?IssueKey {
    assert(project.length > 0);
    assert(tracker.issues.count() <= Tracker.Issues.capacity_max);

    if (random.uintLessThan(u8, 3) != 0) return null;
    return parent_pick(random, tracker, project);
}

fn parent_pick(random: std.Random, tracker: *const Tracker, project: ProjectKey) IssueKey {
    assert(project.length > 0);
    assert(tracker.issues.count() <= Tracker.Issues.capacity_max);

    for (tracker.issues.slice()) |slot| {
        const issue = tracker.issues.get(slot);

        if (random.uintLessThan(u8, 3) != 0) continue;
        if (issue.project.eql(project.slice())) return issue.key;
    }

    return key_pick(random, tracker);
}

fn estimate_generate(random: std.Random) ?f64 {
    assert(limits.estimate_minutes_max < 60_015);

    const minutes = 15 * random.intRangeAtMost(u32, 1, 40);

    assert(minutes % limits.estimate_minutes_step == 0);

    return switch (random.uintLessThan(u8, 16)) {
        0 => 7.5,
        1 => 60_015,
        2, 3, 4, 5 => null,
        else => @floatFromInt(minutes),
    };
}

fn keys_generate(random: std.Random, tracker: *const Tracker, pools: *Pools) []const IssueKey {
    assert(pools.keys.len == wire.list_count_max);
    assert(tracker.issues.count() <= Tracker.Issues.capacity_max);

    const count = if (random.uintLessThan(u8, 16) == 0) 17 else random.uintLessThan(u32, 3);

    for (pools.keys[0..count]) |*key| key.* = key_pick(random, tracker);

    return pools.keys[0..count];
}

fn names_generate(random: std.Random, tracker: *const Tracker, pools: *Pools) []const Label.Name {
    assert(pools.names.len == wire.list_count_max);
    assert(label_texts.len >= 3);

    const count = if (random.uintLessThan(u8, 16) == 0) 9 else random.uintLessThan(u32, 3);

    for (pools.names[0..count], 0..) |*name, index| {
        name.* = label_pick(random, tracker);

        if (index > 0) {
            if (name.eql(pools.names[index - 1].slice())) name.* = name_pick(random);
        }
    }

    return pools.names[0..count];
}

fn trackers_compare(fixture: *Fixture) !void {
    assert(fixture.live.changes.sequence == fixture.replica.changes.sequence);
    assert(fixture.render_live.len == render_bytes_max);

    var live: std.Io.Writer = .fixed(&fixture.render_live);
    var replica: std.Io.Writer = .fixed(&fixture.render_replica);

    try tracker_render(&fixture.live, &live);
    try tracker_render(&fixture.replica, &replica);
    try std.testing.expectEqualStrings(live.buffered(), replica.buffered());
}

fn tracker_render(tracker: *const Tracker, sink: *std.Io.Writer) !void {
    assert(tracker.issues.count() <= Tracker.Issues.capacity_max);
    assert(sink.end == 0);

    var snapshot: json.Writer = .init(sink, wire.options_writer);

    try wire.snapshot_write(Tracker, tracker, &snapshot);
    snapshot.finish();

    for (tracker.issues.slice()) |slot| {
        var detail: json.Writer = .init(sink, wire.options_writer);

        try wire.detail_write(Tracker, tracker, &detail, slot);
        detail.finish();
    }
}

test "replayed commands rebuild the tracker and every step keeps its invariants" {
    const campaign: fuzz.Campaign = .{ .events_max = 2_000, .seed = std.testing.random_seed };

    try run(&campaign);
}
