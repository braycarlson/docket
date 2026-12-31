const std = @import("std");
const json = @import("json");
const journal_module = @import("journal.zig");
const operation_module = @import("operation.zig");
const Problem = @import("problem.zig").Problem;
const tracker_module = @import("tracker.zig");
const wire = @import("wire.zig");

const assert = std.debug.assert;
const Command = operation_module.Command;
const Journal = journal_module.Journal;

pub const region_bytes_max: u32 = 4 * 1024 * 1024;

pub const Commit = union(enum) {
    applied: tracker_module.Outcome,
    failed,
    refused: Problem,
    unchanged,
};

pub const Recovery = struct {
    dropped_bytes: u64,
    records: u64,
};

pub const Replay = struct {
    records: u64,
    valid_end: u64,
};

pub const ReplayError = error{ JournalCorrupt, JournalUnreadable, ReadFailed };
pub const RecoverError = ReplayError || error{ SynchronizeFailed, TruncateFailed };

pub fn StoreType(comptime Tracker: type) type {
    return struct {
        tracker: *Tracker,
        journal: *Journal,
        record: [journal_module.record_bytes_max]u8,

        const Store = @This();

        pub fn init(store: *Store, tracker: *Tracker, journal: *Journal) void {
            assert(journal.size <= std.math.maxInt(u63));
            assert(tracker.issues.count() <= Tracker.Issues.capacity_max);

            store.tracker = tracker;
            store.journal = journal;
        }

        pub fn commit(store: *Store, io: std.Io, command: *const Command) Commit {
            assert(command.actor.length > 0);
            assert(command.at_ms > 0);

            switch (store.tracker.check(&command.operation)) {
                .accepted => {},
                .refused => |problem| return .{ .refused = problem },
                .unchanged => return .unchanged,
            }

            const record = store.encode(command);
            const size_before = store.journal.size;

            store.journal.write(io, record) catch |err| switch (err) {
                error.WriteFailed => return .failed,
            };

            assert(store.journal.size == size_before + record.len);

            return .{ .applied = store.tracker.apply(command) };
        }

        pub fn recover(
            store: *Store,
            io: std.Io,
            window: *[journal_module.record_bytes_max]u8,
            region: *json.Region,
            decoded: *wire.Decoded,
        ) RecoverError!Recovery {
            assert(store.tracker.changes.sequence == 0);
            assert(store.journal.size <= std.math.maxInt(u63));

            var reader = store.journal.file.reader(io, window);

            const replay_result = try store.replay(&reader.interface, region, decoded);

            assert(replay_result.valid_end <= store.journal.size);

            const dropped_bytes = store.journal.size - replay_result.valid_end;

            if (dropped_bytes > 0) try store.journal.truncate(io, replay_result.valid_end);

            store.tracker.invariants_check();

            assert(store.journal.size == replay_result.valid_end);

            return .{ .dropped_bytes = dropped_bytes, .records = replay_result.records };
        }

        pub fn replay(
            store: *Store,
            reader: *std.Io.Reader,
            region: *json.Region,
            decoded: *wire.Decoded,
        ) ReplayError!Replay {
            assert(store.tracker.changes.sequence == 0);
            assert(region.used == 0);

            var scanner: journal_module.Scanner = .init(reader);
            var records: u64 = 0;

            for (0..std.math.maxInt(u32)) |_| {
                const body = scanner.next() orelse break;

                region.reset();
                decoded.init();

                const command = wire.command_decode(region, body, decoded) catch {
                    return error.JournalUnreadable;
                };

                _ = store.tracker.apply(&command);
                records += 1;
            }

            assert(scanner.valid_end <= scanner.offset);

            if (scanner.failure) |failure| {
                return switch (failure) {
                    .corrupt => error.JournalCorrupt,
                    .unreadable => error.ReadFailed,
                };
            }

            return .{ .records = records, .valid_end = scanner.valid_end };
        }

        fn encode(store: *Store, command: *const Command) []const u8 {
            assert(command.actor.length > 0);
            assert(store.record.len == journal_module.record_bytes_max);

            const start = journal_module.header_bytes;
            const body = store.record[start..][0..journal_module.body_bytes_max];

            var sink: std.Io.Writer = .fixed(body);
            var writer: json.Writer = .init(&sink, wire.options_writer);

            wire.command_write(&writer, command) catch unreachable;
            writer.finish();

            return journal_module.record_seal(&store.record, @intCast(sink.end));
        }
    };
}
