const std = @import("std");
const bounded = @import("bounded");
const Actor = @import("actor.zig").Actor;
const ChangesType = @import("changes.zig").ChangesType;
const estimate = @import("estimate.zig");
const history_module = @import("history.zig");
const Issue = @import("issue.zig").Issue;
const IssueKey = @import("key.zig").IssueKey;
const IssuesType = @import("issues.zig").IssuesType;
const Label = @import("label.zig").Label;
const limits = @import("limits.zig");
const operation_module = @import("operation.zig");
const problem_module = @import("problem.zig");
const Project = @import("project.zig").Project;
const ProjectKey = @import("key.zig").ProjectKey;
const text = @import("text.zig");

const assert = std.debug.assert;
const Command = operation_module.Command;
const Decimal = problem_module.Decimal;
const Event = history_module.Event;
const HistoryType = history_module.HistoryType;
const Operation = operation_module.Operation;
const Problem = problem_module.Problem;
const Slot = Issue.Slot;

pub const Capacity = struct {
    change_count_max: u32,
    comment_count_max: u32,
    comment_text_bytes_max: u32,
    event_count_max: u32,
    issue_count_max: u32,

    pub const production: Capacity = .{
        .change_count_max = 4096,
        .comment_count_max = limits.comment_count_max,
        .comment_text_bytes_max = limits.comment_text_bytes_max,
        .event_count_max = limits.event_count_max,
        .issue_count_max = limits.issue_count_max,
    };
};

pub const Verdict = union(enum) {
    accepted,
    refused: Problem,
    unchanged,
};

pub const Outcome = union(enum) {
    comment: u32,
    issue: Slot,
    issue_deleted: IssueKey,
    label: Label.Name,
    label_deleted: Label.Name,
    project: ProjectKey,
    project_deleted: ProjectKey,
};

const Change = union(Operation.IssueChange.Field) {
    blocked_by: []const Slot,
    description: []const u8,
    estimate_minutes: ?u16,
    labels: []const Label.Name,
    parent: ?Slot,
    priority: Issue.Priority,
    status: Issue.Status,
    title: []const u8,
};

const Write = struct {
    actor: Actor,
    at_ms: u64,
    change: Change,
    slot: Slot,
};

const Value = bounded.BufferType(history_module.event_value_bytes_max);

const Values = struct {
    new: Value,
    old: Value,
};

const blockers_limit = "An issue lists at most 16 blockers.";
const labels_limit = "An issue carries at most 8 labels.";
const list_separator = ", ";
const nesting_limit = "Issues nest at most 8 levels deep.";

const project_key_message = "Project key is 2 to 6 capital letters or digits, " ++
    "starting with a letter.";

const estimate_message = "Estimate is a whole number of quarter hours, up to 1,000 hours.";

comptime {
    assert(limits.issue_blocker_count_max == 16);
    assert(limits.issue_label_count_max == 8);
    assert(limits.parent_depth_max == 8);
    assert(limits.estimate_minutes_max == 60_000);
}

pub fn TrackerType(comptime capacity: Capacity) type {
    comptime assert(capacity.issue_count_max > 0);
    comptime assert(capacity.change_count_max > 0);

    return struct {
        issues: Issues,
        history: History,
        changes: Changes,
        labels: Labels,
        projects: Projects,

        const Tracker = @This();
        const Labels = bounded.ArrayType(Label, limits.label_count_max);
        const Projects = bounded.ArrayType(Project, limits.project_count_max);
        const Queue = bounded.ArrayType(Slot, capacity.issue_count_max);
        const Visited = std.StaticBitSet(capacity.issue_count_max);

        const Chain = struct {
            has_self: bool,
            length: u32,
        };

        const Deletion = struct {
            command: *const Command,
            slot: Slot,
        };

        pub const Changes = ChangesType(capacity.change_count_max);
        pub const Issues = IssuesType(capacity.issue_count_max);

        pub const History = HistoryType(.{
            .comment_count_max = capacity.comment_count_max,
            .comment_text_bytes_max = capacity.comment_text_bytes_max,
            .event_count_max = capacity.event_count_max,
            .issue_count_max = capacity.issue_count_max,
        });

        pub fn init(tracker: *Tracker) void {
            tracker.issues.init();
            tracker.history.init();
            tracker.changes.init();
            tracker.labels.count = 0;
            tracker.projects.count = 0;

            assert(tracker.issues.count() == 0);
            assert(tracker.changes.sequence == 0);
        }

        pub fn check(tracker: *const Tracker, operation: *const Operation) Verdict {
            assert(tracker.issues.count() <= capacity.issue_count_max);
            assert(tracker.projects.count <= limits.project_count_max);

            return switch (operation.*) {
                .comment_add => |*request| tracker.comment_verdict(request),
                .issue_change => |*edit| tracker.change_verdict(edit),
                .issue_create => |*draft| verdict_of(tracker.draft_problem(draft)),
                .issue_delete => |*key| verdict_of(tracker.issue_missing(key)),
                .label_create => |name| verdict_of(tracker.label_create_problem(name)),
                .label_delete => |*name| verdict_of(tracker.label_delete_problem(name)),
                .project_create => |*draft| verdict_of(tracker.project_create_problem(draft)),
                .project_delete => |*key| verdict_of(tracker.project_delete_problem(key)),
                .project_rename => |*rename| verdict_of(tracker.project_rename_problem(rename)),
            };
        }

        pub fn apply(tracker: *Tracker, command: *const Command) Outcome {
            assert(command.actor.length > 0);
            assert(tracker.changes.sequence < std.math.maxInt(u64));

            return switch (command.operation) {
                .comment_add => |*request| tracker.comment_apply(command, request),
                .issue_change => |*edit| tracker.change_apply(command, edit),
                .issue_create => |*draft| tracker.create_apply(command, draft),
                .issue_delete => |*key| tracker.delete_apply(command, key),
                .label_create => |name| tracker.label_create_apply(name),
                .label_delete => |*name| tracker.label_delete_apply(command, name),
                .project_create => |*draft| tracker.project_create_apply(command, draft),
                .project_delete => |*key| tracker.project_delete_apply(command, key),
                .project_rename => |*rename| tracker.project_rename_apply(rename),
            };
        }

        pub fn issue_of(tracker: *const Tracker, key: *const IssueKey) ?*const Issue {
            assert(key.length > 0);
            assert(tracker.issues.count() <= capacity.issue_count_max);

            const slot = tracker.issues.find(key) orelse return null;
            return tracker.issues.get(slot);
        }

        pub fn key_of(tracker: *const Tracker, slot: Slot) *const IssueKey {
            assert(tracker.issues.is_live(slot));
            assert(tracker.issues.count() > 0);

            return &tracker.issues.get(slot).key;
        }

        pub fn label_index(tracker: *const Tracker, name: *const Label.Name) ?u32 {
            assert(name.length > 0);
            assert(tracker.labels.count <= limits.label_count_max);

            for (tracker.labels.slice(), 0..) |*label, position| {
                if (!label.name.eql(name.slice())) continue;

                const index: u32 = @intCast(position);

                assert(index < tracker.labels.count);

                return index;
            }

            return null;
        }

        pub fn project_index(tracker: *const Tracker, key: *const ProjectKey) ?u32 {
            assert(key.length > 0);
            assert(tracker.projects.count <= limits.project_count_max);

            for (tracker.projects.slice(), 0..) |*project, position| {
                if (!project.key.eql(key.slice())) continue;

                const index: u32 = @intCast(position);

                assert(index < tracker.projects.count);

                return index;
            }

            return null;
        }

        fn comment_verdict(tracker: *const Tracker, request: *const Operation.CommentAdd) Verdict {
            assert(request.body.len <= limits.text_bytes_max);
            assert(request.issue.length > 0);

            const slot = tracker.issues.find(&request.issue) orelse {
                return .{ .refused = missing(.issue, request.issue.slice()) };
            };

            if (text.comment_check(request.body)) |problem| return .{ .refused = problem };

            const count = tracker.history.comment_count_of(slot);

            if (count >= limits.comment_count_per_issue_max) {
                const limit = Decimal.init(limits.comment_count_per_issue_max);

                return .{ .refused = Problem.init(.comment, &.{
                    request.issue.slice(),
                    " holds ",
                    limit.slice(),
                    " comments, its limit.",
                }) };
            }

            if (tracker.history.comments.full()) {
                return .{ .refused = full(.comment, History.comment_count_max, "comments") };
            }

            if (!tracker.history.comment_fits(@intCast(request.body.len))) {
                const storage = "The tracker's comment storage is full.";
                const problem = Problem.init(.comment, &.{storage});

                return .{ .refused = problem };
            }

            return .accepted;
        }

        fn change_verdict(tracker: *const Tracker, edit: *const Operation.IssueEdit) Verdict {
            assert(edit.issue.length > 0);
            assert(tracker.issues.count() <= capacity.issue_count_max);

            const slot = tracker.issues.find(&edit.issue) orelse {
                return .{ .refused = missing(.issue, edit.issue.slice()) };
            };

            const issue = tracker.issues.get(slot);

            if (tracker.is_change_equal(issue, &edit.change)) return .unchanged;
            return verdict_of(tracker.change_problem(slot, &edit.change));
        }

        fn change_problem(
            tracker: *const Tracker,
            slot: Slot,
            change: *const Operation.IssueChange,
        ) ?Problem {
            assert(tracker.issues.is_live(slot));
            assert(tracker.labels.count <= limits.label_count_max);

            const issue = tracker.issues.get(slot);

            return switch (change.*) {
                .blocked_by => |blockers| tracker.blockers_problem(slot, blockers),
                .description => |description| text.description_check(description),
                .estimate_minutes => |minutes| estimate_problem(minutes),
                .labels => |names| tracker.labels_problem(names),
                .parent => |parent| tracker.parent_problem(parent, &issue.project, slot),
                .priority, .status => null,
                .title => |title| text.title_check(title),
            };
        }

        fn is_change_equal(
            tracker: *const Tracker,
            issue: *const Issue,
            change: *const Operation.IssueChange,
        ) bool {
            assert(issue.number >= 1);
            assert(tracker.issues.count() > 0);

            return switch (change.*) {
                .blocked_by => |blockers| tracker.is_blockers_equal(issue, blockers),
                .description => |value| std.mem.eql(u8, issue.description.slice(), value),
                .estimate_minutes => |minutes| is_estimate_equal(issue.estimate_minutes, minutes),
                .labels => |names| is_labels_equal(issue, names),
                .parent => |parent| tracker.is_parent_equal(issue.parent, parent),
                .priority => |priority| issue.priority == priority,
                .status => |status| issue.status == status,
                .title => |title| std.mem.eql(u8, issue.title.slice(), title),
            };
        }

        fn is_blockers_equal(
            tracker: *const Tracker,
            issue: *const Issue,
            blockers: []const IssueKey,
        ) bool {
            assert(issue.blocked_by.count <= limits.issue_blocker_count_max);
            assert(blockers.len <= limits.input_length_max);

            if (issue.blocked_by.count != blockers.len) return false;

            for (issue.blocked_by.slice(), blockers) |slot, *key| {
                if (!tracker.key_of(slot).eql(key.slice())) return false;
            }

            return true;
        }

        fn is_parent_equal(tracker: *const Tracker, parent: ?Slot, key: ?IssueKey) bool {
            if (parent) |slot| assert(tracker.issues.is_live(slot));
            if (key) |found| assert(found.length > 0);
            assert(tracker.issues.count() > 0);
            assert(tracker.issues.count() <= capacity.issue_count_max);

            const slot = parent orelse return key == null;
            const other = key orelse return false;

            return tracker.key_of(slot).eql(other.slice());
        }

        fn draft_problem(tracker: *const Tracker, draft: *const Operation.Draft) ?Problem {
            assert(draft.title.len <= limits.text_bytes_max);
            assert(draft.description.len <= limits.text_bytes_max);

            if (tracker.project_index(&draft.project) == null) {
                return Problem.init(.project, &.{
                    "Project ",
                    draft.project.slice(),
                    " does not exist.",
                });
            }

            if (tracker.issues.full()) return full(.issue, capacity.issue_count_max, "issues");
            if (text.title_check(draft.title)) |problem| return problem;
            if (text.description_check(draft.description)) |problem| return problem;
            if (estimate_problem(draft.estimate_minutes)) |problem| return problem;
            if (tracker.labels_problem(draft.labels)) |problem| return problem;
            const self: ?Slot = null;
            const parent_found = tracker.parent_problem(draft.parent, &draft.project, self);

            if (parent_found) |problem| return problem;
            if (tracker.blockers_problem(self, draft.blocked_by)) |problem| return problem;

            const index = tracker.project_index(&draft.project) orelse unreachable;
            const project = tracker.projects.get(index);

            if (project.is_number_left()) return null;

            return Problem.init(.project, &.{
                "Project ",
                project.key.slice(),
                " has used its last issue number.",
            });
        }

        fn issue_missing(tracker: *const Tracker, key: *const IssueKey) ?Problem {
            assert(key.length > 0);
            assert(tracker.issues.count() <= capacity.issue_count_max);

            if (tracker.issues.find(key) != null) return null;
            return missing(.issue, key.slice());
        }

        fn label_create_problem(tracker: *const Tracker, source: []const u8) ?Problem {
            assert(source.len <= limits.text_bytes_max);
            assert(tracker.labels.count <= limits.label_count_max);

            if (text.label_check(source)) |problem| return problem;

            const name = Label.Name.parse(source) orelse unreachable;

            if (tracker.label_index(&name) != null) {
                return Problem.init(.label, &.{ "Label ", name.slice(), " exists." });
            }

            if (tracker.labels.full()) return full(.label, limits.label_count_max, "labels");
            return null;
        }

        fn label_delete_problem(tracker: *const Tracker, name: *const Label.Name) ?Problem {
            assert(name.length > 0);
            assert(tracker.labels.count <= limits.label_count_max);

            if (tracker.label_index(name) != null) return null;
            return Problem.init(.label, &.{ "Label ", name.slice(), " does not exist." });
        }

        fn project_create_problem(
            tracker: *const Tracker,
            draft: *const Operation.ProjectDraft,
        ) ?Problem {
            assert(draft.key.len <= limits.text_bytes_max);
            assert(draft.name.len <= limits.text_bytes_max);

            const key = ProjectKey.parse(draft.key) orelse {
                return Problem.init(.project_key, &.{project_key_message});
            };

            if (text.project_name_check(draft.name)) |problem| return problem;

            if (tracker.project_index(&key) != null) {
                return Problem.init(.project_key, &.{ "Project ", key.slice(), " exists." });
            }

            if (tracker.projects.full()) {
                return full(.project, limits.project_count_max, "projects");
            }

            return null;
        }

        fn project_delete_problem(tracker: *const Tracker, key: *const ProjectKey) ?Problem {
            assert(key.length > 0);
            assert(tracker.projects.count <= limits.project_count_max);

            if (tracker.project_index(key) != null) return null;
            return Problem.init(.project, &.{ "Project ", key.slice(), " does not exist." });
        }

        fn project_rename_problem(
            tracker: *const Tracker,
            rename: *const Operation.ProjectRename,
        ) ?Problem {
            assert(rename.key.length > 0);
            assert(rename.name.len <= limits.text_bytes_max);

            if (tracker.project_index(&rename.key) == null) {
                return Problem.init(.project, &.{
                    "Project ",
                    rename.key.slice(),
                    " does not exist.",
                });
            }

            return text.project_name_check(rename.name);
        }

        fn blockers_problem(
            tracker: *const Tracker,
            self: ?Slot,
            blockers: []const IssueKey,
        ) ?Problem {
            if (self) |slot| assert(tracker.issues.is_live(slot));
            assert(blockers.len <= limits.input_length_max);
            assert(tracker.issues.count() <= capacity.issue_count_max);

            if (blockers.len > limits.issue_blocker_count_max) {
                return Problem.init(.blocked_by, &.{blockers_limit});
            }

            if (keys_repeat(blockers)) {
                return Problem.init(.blocked_by, &.{"Blockers repeat an issue."});
            }

            var starts: Issue.Blockers = .empty;

            for (blockers) |*blocker| {
                if (self) |slot| {
                    if (tracker.key_of(slot).eql(blocker.slice())) {
                        return Problem.init(.blocked_by, &.{"An issue cannot block itself."});
                    }
                }

                const found = tracker.issues.find(blocker) orelse {
                    return missing(.blocked_by, blocker.slice());
                };

                starts.push_slot_assume_capacity().* = found;
            }

            const slot = self orelse return null;

            if (!tracker.is_blocking_reachable(starts.slice(), slot)) return null;

            return Problem.init(.blocked_by, &.{
                "Those blockers would make ",
                tracker.key_of(slot).slice(),
                " block itself.",
            });
        }

        fn is_blocking_reachable(tracker: *const Tracker, starts: []const Slot, target: Slot) bool {
            assert(starts.len <= limits.issue_blocker_count_max);
            assert(tracker.issues.is_live(target));

            var visited: Visited = .empty;
            var queue: Queue = undefined;

            queue.count = 0;

            for (starts) |slot| {
                if (visited.isSet(@backingInt(slot))) continue;

                visited.set(@backingInt(slot));
                queue.push_slot_assume_capacity().* = slot;
            }

            for (0..capacity.issue_count_max) |head| {
                if (head == queue.count) return false;

                const slot = queue.get(@intCast(head)).*;

                if (slot == target) return true;

                for (tracker.issues.get(slot).blocked_by.slice()) |blocker| {
                    if (visited.isSet(@backingInt(blocker))) continue;

                    visited.set(@backingInt(blocker));
                    queue.push_slot_assume_capacity().* = blocker;
                }
            }

            return false;
        }

        fn labels_problem(tracker: *const Tracker, names: []const Label.Name) ?Problem {
            assert(names.len <= limits.input_length_max);
            assert(tracker.labels.count <= limits.label_count_max);

            if (names.len > limits.issue_label_count_max) {
                return Problem.init(.labels, &.{labels_limit});
            }

            if (names_repeat(names)) return Problem.init(.labels, &.{"Labels list a name twice."});

            for (names) |*name| {
                if (tracker.label_index(name) == null) {
                    return Problem.init(.labels, &.{ "Label ", name.slice(), " does not exist." });
                }
            }

            return null;
        }

        fn parent_problem(
            tracker: *const Tracker,
            parent: ?IssueKey,
            project: *const ProjectKey,
            self: ?Slot,
        ) ?Problem {
            if (parent) |key| assert(key.length > 0);
            if (self) |slot| assert(tracker.issues.is_live(slot));
            assert(project.length > 0);
            assert(tracker.issues.count() <= capacity.issue_count_max);

            const key = parent orelse return null;

            if (self) |slot| {
                if (tracker.key_of(slot).eql(key.slice())) {
                    return Problem.init(.parent, &.{"An issue cannot be its own parent."});
                }
            }

            const candidate = tracker.issues.find(&key) orelse return missing(.parent, key.slice());

            if (!tracker.issues.get(candidate).project.eql(project.slice())) {
                return Problem.init(.parent, &.{ key.slice(), " is in another project." });
            }

            const chain = tracker.parent_chain(candidate, self);
            const slot = self orelse return depth_problem(chain.length);

            if (chain.has_self) {
                return Problem.init(.parent, &.{
                    key.slice(),
                    " is already under ",
                    tracker.key_of(slot).slice(),
                    ".",
                });
            }

            return depth_problem(chain.length + tracker.subtree_height(slot));
        }

        fn parent_chain(tracker: *const Tracker, start: Slot, self: ?Slot) Chain {
            if (self) |slot| assert(tracker.issues.is_live(slot));
            assert(tracker.issues.is_live(start));
            assert(limits.parent_depth_max > 0);

            var chain: Chain = .{ .has_self = false, .length = 0 };
            var current = start;

            for (0..limits.parent_depth_max + 1) |_| {
                chain.length += 1;

                if (self == current) chain.has_self = true;

                current = tracker.issues.get(current).parent orelse return chain;
            }

            unreachable;
        }

        fn subtree_height(tracker: *const Tracker, root: Slot) u32 {
            assert(tracker.issues.is_live(root));
            assert(limits.parent_depth_max > 0);

            var frontier: Visited = .empty;

            frontier.set(@backingInt(root));

            for (0..limits.parent_depth_max + 1) |height| {
                var children: Visited = .empty;

                for (tracker.issues.slice()) |slot| {
                    const parent = tracker.issues.get(slot).parent orelse continue;
                    if (frontier.isSet(@backingInt(parent))) children.set(@backingInt(slot));
                }

                if (children.count() == 0) {
                    const result: u32 = @intCast(height);

                    assert(result <= limits.parent_depth_max);

                    return result;
                }

                frontier = children;
            }

            unreachable;
        }

        fn comment_apply(
            tracker: *Tracker,
            command: *const Command,
            request: *const Operation.CommentAdd,
        ) Outcome {
            assert(request.body.len <= limits.comment_bytes_max);
            assert(command.at_ms < std.math.maxInt(u64));

            const slot = tracker.issues.find(&request.issue) orelse unreachable;

            const comment = tracker.history.comment_add(&.{
                .actor = command.actor,
                .body = request.body,
                .created_ms = command.at_ms,
                .issue = slot,
            });

            const issue = tracker.issues.get_mutable(slot);

            issue.updated_ms = @max(issue.updated_ms, command.at_ms);
            tracker.changes.push(.{ .issue_saved = issue.key });

            tracker.history.event_add(&.{
                .actor = command.actor,
                .at_ms = command.at_ms,
                .issue = slot,
                .kind = .comment,
                .value_new = "",
                .value_old = "",
            });

            tracker.changes.push(.{ .comment_added = comment.sequence });

            return .{ .comment = comment.sequence };
        }

        fn change_apply(
            tracker: *Tracker,
            command: *const Command,
            edit: *const Operation.IssueEdit,
        ) Outcome {
            assert(edit.issue.length > 0);
            assert(command.actor.length > 0);

            const slot = tracker.issues.find(&edit.issue) orelse unreachable;

            var blockers: Issue.Blockers = .empty;

            const change: Change = switch (edit.change) {
                .blocked_by => |keys| .{ .blocked_by = tracker.slots_of(keys, &blockers) },
                .description => |description| .{ .description = description },
                .estimate_minutes => |minutes| .{ .estimate_minutes = estimate_of(minutes) },
                .labels => |names| .{ .labels = names },
                .parent => |parent| .{ .parent = tracker.slot_of(parent) },
                .priority => |priority| .{ .priority = priority },
                .status => |status| .{ .status = status },
                .title => |title| .{ .title = title },
            };

            tracker.write(&.{
                .actor = command.actor,
                .at_ms = command.at_ms,
                .change = change,
                .slot = slot,
            });

            return .{ .issue = slot };
        }

        fn create_apply(
            tracker: *Tracker,
            command: *const Command,
            draft: *const Operation.Draft,
        ) Outcome {
            assert(draft.title.len <= limits.title_bytes_max);
            assert(draft.blocked_by.len <= limits.issue_blocker_count_max);

            const index = tracker.project_index(&draft.project) orelse unreachable;
            const project = tracker.projects.get_mutable(index);
            const number = project.number_next;

            assert(project.is_number_left());

            project.number_next += 1;

            const key = IssueKey.init(&project.key, number);
            const slot = tracker.issues.claim(&key);
            const issue = tracker.issues.get_mutable(slot);

            issue.blocked_by = .empty;
            issue.description = .empty;
            issue.labels = .empty;
            issue.title = .empty;

            _ = tracker.slots_of(draft.blocked_by, &issue.blocked_by);
            issue.closed_ms = if (draft.status.is_closed()) command.at_ms else null;
            issue.created_ms = command.at_ms;
            issue.description.set(draft.description) catch unreachable;
            issue.estimate_minutes = estimate_of(draft.estimate_minutes);
            issue.labels.set(draft.labels) catch unreachable;
            issue.number = number;
            issue.parent = tracker.slot_of(draft.parent);
            issue.priority = draft.priority;
            issue.project = draft.project;
            issue.status = draft.status;
            issue.title.set(draft.title) catch unreachable;
            issue.updated_ms = command.at_ms;

            assert(issue.is_closed_consistent());

            tracker.changes.push(.{ .issue_saved = key });
            tracker.event_blank(command, slot, .created);

            return .{ .issue = slot };
        }

        fn delete_apply(tracker: *Tracker, command: *const Command, key: *const IssueKey) Outcome {
            assert(key.length > 0);
            assert(tracker.issues.count() > 0);

            const deleted = tracker.issues.find(key) orelse unreachable;

            for (0..capacity.issue_count_max) |position| {
                if (position == tracker.issues.count()) break;

                const slot = tracker.issues.slice()[position];
                const deletion: Deletion = .{ .command = command, .slot = deleted };

                if (slot != deleted) tracker.references_clear(&deletion, slot);
            }

            tracker.history.issue_forget(deleted);
            tracker.issues.remove(deleted);
            tracker.changes.push(.{ .issue_deleted = key.* });

            assert(tracker.issues.find(key) == null);

            return .{ .issue_deleted = key.* };
        }

        fn references_clear(tracker: *Tracker, deletion: *const Deletion, slot: Slot) void {
            assert(slot != deletion.slot);
            assert(tracker.issues.is_live(deletion.slot));

            const command = deletion.command;
            const deleted = deletion.slot;

            if (tracker.issues.get(slot).parent == deleted) {
                tracker.write(&.{
                    .actor = command.actor,
                    .at_ms = command.at_ms,
                    .change = .{ .parent = null },
                    .slot = slot,
                });
            }

            const issue = tracker.issues.get(slot);

            if (!issue.has_blocker(deleted)) return;

            var kept: Issue.Blockers = .empty;

            for (issue.blocked_by.slice()) |blocker| {
                if (blocker != deleted) kept.push_slot_assume_capacity().* = blocker;
            }

            tracker.write(&.{
                .actor = command.actor,
                .at_ms = command.at_ms,
                .change = .{ .blocked_by = kept.slice() },
                .slot = slot,
            });
        }

        fn label_create_apply(tracker: *Tracker, source: []const u8) Outcome {
            assert(source.len <= limits.label_name_length_max);
            assert(!tracker.labels.full());

            const name = Label.Name.parse(source) orelse unreachable;
            const hue = Label.Hue.of_index(tracker.labels.count);

            assert(tracker.label_index(&name) == null);

            tracker.labels.push_slot_assume_capacity().* = .{ .hue = hue, .name = name };
            tracker.changes.push(.{ .label_saved = name });

            return .{ .label = name };
        }

        fn label_delete_apply(
            tracker: *Tracker,
            command: *const Command,
            name: *const Label.Name,
        ) Outcome {
            assert(name.length > 0);
            assert(tracker.labels.count > 0);

            const index = tracker.label_index(name) orelse unreachable;

            for (tracker.issues.slice()) |slot| {
                const issue = tracker.issues.get(slot);

                if (!issue.has_label(name)) continue;

                var kept: Issue.Labels = .empty;

                for (issue.labels.slice()) |*label| {
                    if (!label.eql(name.slice())) kept.push_slot_assume_capacity().* = label.*;
                }

                tracker.write(&.{
                    .actor = command.actor,
                    .at_ms = command.at_ms,
                    .change = .{ .labels = kept.slice() },
                    .slot = slot,
                });
            }

            const labels = tracker.labels.slice_mutable();

            std.mem.copyForwards(Label, labels[index .. labels.len - 1], labels[index + 1 ..]);
            tracker.labels.truncate(tracker.labels.count - 1);
            tracker.changes.push(.{ .label_deleted = name.* });

            assert(tracker.label_index(name) == null);

            return .{ .label_deleted = name.* };
        }

        fn project_create_apply(
            tracker: *Tracker,
            command: *const Command,
            draft: *const Operation.ProjectDraft,
        ) Outcome {
            assert(draft.name.len <= limits.project_name_bytes_max);
            assert(!tracker.projects.full());

            const key = ProjectKey.parse(draft.key) orelse unreachable;
            const project = tracker.projects.push_slot_assume_capacity();

            project.* = .{
                .created_ms = command.at_ms,
                .key = key,
                .name = .empty,
                .number_next = 1,
            };

            project.name.set(draft.name) catch unreachable;
            tracker.changes.push(.{ .project_saved = key });

            return .{ .project = key };
        }

        fn project_delete_apply(
            tracker: *Tracker,
            command: *const Command,
            key: *const ProjectKey,
        ) Outcome {
            assert(key.length > 0);
            assert(tracker.projects.count > 0);

            for (0..capacity.issue_count_max + 1) |_| {
                const slot = tracker.project_issue_first(key) orelse break;
                const issue_key = tracker.issues.get(slot).key;

                _ = tracker.delete_apply(command, &issue_key);
            }

            assert(tracker.project_issue_first(key) == null);

            const index = tracker.project_index(key) orelse unreachable;
            const projects = tracker.projects.slice_mutable();
            const kept = projects[index + 1 ..];

            std.mem.copyForwards(Project, projects[index .. projects.len - 1], kept);
            tracker.projects.truncate(tracker.projects.count - 1);
            tracker.changes.push(.{ .project_deleted = key.* });

            assert(tracker.project_index(key) == null);

            return .{ .project_deleted = key.* };
        }

        fn project_issue_first(tracker: *const Tracker, key: *const ProjectKey) ?Slot {
            assert(key.length > 0);
            assert(tracker.issues.count() <= capacity.issue_count_max);

            for (tracker.issues.slice()) |slot| {
                if (tracker.issues.get(slot).project.eql(key.slice())) return slot;
            }

            return null;
        }

        fn project_rename_apply(tracker: *Tracker, rename: *const Operation.ProjectRename) Outcome {
            assert(rename.key.length > 0);
            assert(rename.name.len <= limits.project_name_bytes_max);

            const index = tracker.project_index(&rename.key) orelse unreachable;
            const project = tracker.projects.get_mutable(index);

            project.name.set(rename.name) catch unreachable;
            tracker.changes.push(.{ .project_saved = rename.key });

            return .{ .project = rename.key };
        }

        fn write(tracker: *Tracker, request: *const Write) void {
            assert(tracker.issues.is_live(request.slot));
            assert(request.actor.length > 0);

            const values = tracker.values_of(request.slot, &request.change);
            const issue = tracker.issues.get_mutable(request.slot);
            const at_ms = @max(request.at_ms, issue.updated_ms);

            switch (request.change) {
                .blocked_by => |blockers| issue.blocked_by.set(blockers) catch unreachable,
                .description => |description| issue.description.set(description) catch unreachable,
                .estimate_minutes => |minutes| issue.estimate_minutes = minutes,
                .labels => |names| issue.labels.set(names) catch unreachable,
                .parent => |parent| issue.parent = parent,
                .priority => |priority| issue.priority = priority,
                .status => |status| status_apply(issue, status, at_ms),
                .title => |title| issue.title.set(title) catch unreachable,
            }

            issue.updated_ms = at_ms;

            assert(issue.is_closed_consistent());

            tracker.changes.push(.{ .issue_saved = issue.key });

            tracker.history.event_add(&.{
                .actor = request.actor,
                .at_ms = request.at_ms,
                .issue = request.slot,
                .kind = kind_of(&request.change),
                .value_new = values.new.slice(),
                .value_old = values.old.slice(),
            });
        }

        fn event_blank(
            tracker: *Tracker,
            command: *const Command,
            slot: Slot,
            kind: Event.Kind,
        ) void {
            assert(tracker.issues.is_live(slot));
            assert(command.actor.length > 0);

            tracker.history.event_add(&.{
                .actor = command.actor,
                .at_ms = command.at_ms,
                .issue = slot,
                .kind = kind,
                .value_new = "",
                .value_old = "",
            });
        }

        fn values_of(tracker: *const Tracker, slot: Slot, change: *const Change) Values {
            assert(tracker.issues.is_live(slot));
            assert(tracker.issues.count() > 0);

            const issue = tracker.issues.get(slot);

            var values: Values = .{ .new = .empty, .old = .empty };

            switch (change.*) {
                .blocked_by => |blockers| {
                    tracker.keys_join(&values.old, issue.blocked_by.slice());
                    tracker.keys_join(&values.new, blockers);
                },
                .description => {},
                .estimate_minutes => |minutes| {
                    estimate_text(&values.old, issue.estimate_minutes);
                    estimate_text(&values.new, minutes);
                },
                .labels => |names| {
                    names_join(&values.old, issue.labels.slice());
                    names_join(&values.new, names);
                },
                .parent => |parent| {
                    tracker.key_text(&values.old, issue.parent);
                    tracker.key_text(&values.new, parent);
                },
                .priority => |priority| {
                    values.old.push(@tagName(issue.priority)) catch unreachable;
                    values.new.push(@tagName(priority)) catch unreachable;
                },
                .status => |status| {
                    values.old.push(@tagName(issue.status)) catch unreachable;
                    values.new.push(@tagName(status)) catch unreachable;
                },
                .title => |title| {
                    values.old.push(issue.title.slice()) catch unreachable;
                    values.new.push(title) catch unreachable;
                },
            }

            return values;
        }

        fn keys_join(tracker: *const Tracker, value: *Value, slots: []const Slot) void {
            assert(slots.len <= limits.issue_blocker_count_max);
            assert(value.count() == 0);

            for (slots, 0..) |slot, index| {
                if (index > 0) value.push(list_separator) catch unreachable;

                value.push(tracker.key_of(slot).slice()) catch unreachable;
            }
        }

        fn key_text(tracker: *const Tracker, value: *Value, slot: ?Slot) void {
            if (slot) |parent| assert(tracker.issues.is_live(parent));
            assert(value.count() == 0);
            assert(tracker.issues.count() > 0);

            const parent = slot orelse return;

            value.push(tracker.key_of(parent).slice()) catch unreachable;
        }

        fn slot_of(tracker: *const Tracker, key: ?IssueKey) ?Slot {
            if (key) |found| assert(found.length > 0);
            assert(tracker.issues.count() <= capacity.issue_count_max);
            assert(capacity.issue_count_max > 0);

            const found = key orelse return null;
            return tracker.issues.find(&found) orelse unreachable;
        }

        fn slots_of(
            tracker: *const Tracker,
            keys: []const IssueKey,
            slots: *Issue.Blockers,
        ) []const Slot {
            assert(keys.len <= limits.issue_blocker_count_max);
            assert(slots.count == 0);

            for (keys) |*key| {
                slots.push_slot_assume_capacity().* = tracker.issues.find(key) orelse unreachable;
            }

            return slots.slice();
        }

        pub fn invariants_check(tracker: *const Tracker) void {
            assert(tracker.issues.count() <= capacity.issue_count_max);
            assert(tracker.labels.count <= limits.label_count_max);

            for (tracker.issues.slice()) |slot| {
                const issue = tracker.issues.get(slot);
                const project_slot = tracker.project_index(&issue.project) orelse unreachable;
                const project = tracker.projects.get(project_slot);

                assert(issue.is_closed_consistent());
                assert(issue.number < project.number_next);
                const key_expected = IssueKey.init(&issue.project, issue.number);

                assert(issue.key.eql(key_expected.slice()));
                assert(tracker.issues.find(&issue.key) == slot);

                for (issue.labels.slice()) |*name| assert(tracker.label_index(name) != null);

                for (issue.blocked_by.slice()) |blocker| {
                    assert(blocker != slot);
                    assert(tracker.issues.is_live(blocker));
                }

                if (issue.parent) |parent| {
                    assert(tracker.issues.is_live(parent));
                    assert(tracker.issues.get(parent).project.eql(issue.project.slice()));
                    assert(tracker.parent_chain(parent, slot).length < limits.parent_depth_max + 1);
                }
            }

            for (tracker.history.comments.slice()) |*comment| {
                assert(tracker.issues.is_live(comment.issue));
            }

            for (tracker.history.events.slice()) |*event| {
                assert(tracker.issues.is_live(event.issue));
            }
        }
    };
}

fn verdict_of(problem: ?Problem) Verdict {
    if (problem) |found| assert(found.length > 0);
    if (problem) |found| return .{ .refused = found };
    return .accepted;
}

fn missing(field: Problem.Field, name: []const u8) Problem {
    assert(name.len > 0);
    assert(name.len <= limits.input_length_max);

    return Problem.init(field, &.{ name, " does not exist." });
}

fn full(field: Problem.Field, count: u32, noun: []const u8) Problem {
    assert(count > 0);
    assert(noun.len > 0);

    const limit = Decimal.init(count);

    return Problem.init(
        field,
        &.{ "The tracker holds ", limit.slice(), " ", noun, ", its limit." },
    );
}

fn depth_problem(depth: u32) ?Problem {
    assert(depth >= 1);
    assert(depth <= 2 * limits.parent_depth_max + 2);

    if (depth <= limits.parent_depth_max) return null;
    return Problem.init(.parent, &.{nesting_limit});
}

fn estimate_problem(minutes: ?f64) ?Problem {
    if (minutes) |value| assert(!std.math.isNan(value));
    const value = minutes orelse return null;

    assert(!std.math.isNan(value));

    if (estimate.is_valid_number(value)) return null;
    return Problem.init(.estimate, &.{estimate_message});
}

fn estimate_of(minutes: ?f64) ?u16 {
    if (minutes) |value| assert(estimate.is_valid_number(value));
    const value = minutes orelse return null;

    assert(estimate.is_valid_number(value));

    return @intFromFloat(value);
}

fn is_estimate_equal(current: ?u16, minutes: ?f64) bool {
    if (current) |value| assert(estimate.is_valid(value));
    if (minutes) |value| assert(!std.math.isNan(value));
    const value = minutes orelse return current == null;
    const existing = current orelse return false;

    assert(estimate.is_valid(existing));

    return @as(f64, @floatFromInt(existing)) == value;
}

fn estimate_text(value: *Value, minutes: ?u16) void {
    if (minutes) |found| assert(estimate.is_valid(found));
    assert(value.count() == 0);
    assert(Value.capacity_max >= estimate.Text.bytes_max);

    const found = minutes orelse return;
    const formatted = estimate.format(found);

    value.push(formatted.slice()) catch unreachable;
}

fn is_labels_equal(issue: *const Issue, names: []const Label.Name) bool {
    assert(issue.labels.count <= limits.issue_label_count_max);
    assert(names.len <= limits.input_length_max);

    const labels = issue.labels.slice();

    if (labels.len != names.len) return false;

    for (labels, names) |*label, *name| {
        if (!label.eql(name.slice())) return false;
    }

    return true;
}

fn names_join(value: *Value, names: []const Label.Name) void {
    assert(names.len <= limits.issue_label_count_max);
    assert(value.count() == 0);

    for (names, 0..) |*name, index| {
        if (index > 0) value.push(list_separator) catch unreachable;

        value.push(name.slice()) catch unreachable;
    }
}

fn keys_repeat(keys: []const IssueKey) bool {
    assert(keys.len <= limits.issue_blocker_count_max);

    for (keys, 0..) |*key, index| {
        for (keys[index + 1 ..]) |*other| {
            if (key.eql(other.slice())) return true;
        }
    }

    return false;
}

fn names_repeat(names: []const Label.Name) bool {
    assert(names.len <= limits.issue_label_count_max);

    for (names, 0..) |*name, index| {
        for (names[index + 1 ..]) |*other| {
            if (name.eql(other.slice())) return true;
        }
    }

    return false;
}

fn kind_of(change: *const Change) Event.Kind {
    return switch (change.*) {
        .blocked_by => .blocked_by,
        .description => .description,
        .estimate_minutes => .estimate,
        .labels => .labels,
        .parent => .parent,
        .priority => .priority,
        .status => .status,
        .title => .title,
    };
}

fn status_apply(issue: *Issue, status: Issue.Status, at_ms: u64) void {
    assert(issue.status != status);
    assert(at_ms >= issue.updated_ms);

    const closed_before = issue.status.is_closed();
    const closed_after = status.is_closed();

    issue.status = status;

    if (closed_before == closed_after) return;

    issue.closed_ms = if (closed_after) at_ms else null;
}
