const std = @import("std");

const assert = std.debug.assert;
const linux = std.os.linux;
const log = std.log.scoped(.journal);
const Checksum = std.hash.crc.@"CRC-32/ISCSI";

pub const record_bytes_max: u32 = 128 * 1024;
pub const header_bytes: u32 = checksum_digits + 1;
pub const body_bytes_max: u32 = record_bytes_max - header_bytes - 1;

const checksum_digits: u32 = 8;
const lines_max: u64 = 1 << 32;

pub const Journal = struct {
    file: std.Io.File,
    size: u64,
    rewind_pending: bool,

    pub const OpenError = error{ Locked, SynchronizeFailed } || std.Io.File.OpenError ||
        std.Io.File.LengthError;

    pub const WriteError = error{WriteFailed};

    pub fn open(
        journal: *Journal,
        io: std.Io,
        directory: std.Io.Dir,
        name: []const u8,
    ) OpenError!void {
        assert(directory.handle >= 0);
        assert(name.len > 0);
        assert(std.mem.findScalar(u8, name, '/') == null);

        const access: std.Io.Dir.AccessOptions = .{
            .execute = false,
            .follow_symlinks = false,
            .read = false,
            .write = false,
        };

        const existed = if (directory.access(io, name, access)) true else |err| switch (err) {
            error.FileNotFound => false,
            else => |failure| absent: {
                log.warn("could not look for the journal ({t})", .{failure});

                break :absent false;
            },
        };

        journal.file = directory.createFile(io, name, .{
            .exclusive = false,
            .lock = .exclusive,
            .lock_nonblocking = true,
            .permissions = .default_file,
            .read = true,
            .resolve_beneath = false,
            .truncate = false,
        }) catch |err| switch (err) {
            error.WouldBlock => return error.Locked,
            else => |failure| return failure,
        };

        errdefer journal.file.close(io);

        journal.size = try journal.file.length(io);
        journal.rewind_pending = false;

        if (!existed) try directory_synchronize(io, directory);

        assert(journal.size <= std.math.maxInt(u63));
    }

    fn directory_synchronize(io: std.Io, directory: std.Io.Dir) error{SynchronizeFailed}!void {
        assert(directory.handle >= 0);

        const readable = directory.openDir(
            io,
            ".",
            .{ .iterate = true },
        ) catch return error.SynchronizeFailed;

        defer readable.close(io);

        if (linux.errno(linux.fsync(readable.handle)) != .SUCCESS) return error.SynchronizeFailed;
    }

    pub fn close(journal: *Journal, io: std.Io) void {
        assert(journal.size <= std.math.maxInt(u63));

        journal.file.close(io);
    }

    pub fn truncate(
        journal: *Journal,
        io: std.Io,
        size: u64,
    ) error{ TruncateFailed, SynchronizeFailed }!void {
        assert(size <= journal.size);
        assert(journal.size <= std.math.maxInt(u63));

        assert(!journal.rewind_pending);

        journal.file.setLength(io, size) catch return error.TruncateFailed;
        journal.file.sync(io) catch return error.SynchronizeFailed;
        journal.size = size;
    }

    pub fn write(journal: *Journal, io: std.Io, record: []const u8) WriteError!void {
        assert(record.len > header_bytes);
        assert(record_open(record) != null);

        if (journal.rewind_pending) journal.rewind(io);
        if (journal.rewind_pending) return error.WriteFailed;

        journal.file.writePositionalAll(io, record, journal.size) catch return journal.abandon(io);
        journal.file.sync(io) catch return journal.abandon(io);

        journal.size += record.len;
    }

    fn abandon(journal: *Journal, io: std.Io) WriteError {
        assert(!journal.rewind_pending);
        assert(journal.size <= std.math.maxInt(u63));

        journal.rewind(io);

        return error.WriteFailed;
    }

    fn rewind(journal: *Journal, io: std.Io) void {
        assert(journal.size <= std.math.maxInt(u63));
        assert(journal.file.handle >= 0);

        journal.rewind_pending = true;
        journal.file.setLength(io, journal.size) catch |err| return rewind_log(err);
        journal.file.sync(io) catch |err| return rewind_log(err);
        journal.rewind_pending = false;
    }

    fn rewind_log(err: anyerror) void {
        assert(@errorName(err).len > 0);
        assert(@intFromError(err) > 0);

        log.warn(
            "could not drop a failed write from the journal ({t}); the next write retries",
            .{err},
        );
    }
};

pub fn record_seal(buffer: []u8, body_length: u32) []const u8 {
    assert(body_length > 0);
    assert(header_bytes + body_length + 1 <= buffer.len);

    const body = buffer[header_bytes..][0..body_length];
    const checksum = Checksum.hash(body);

    _ = std.mem.print(buffer[0..checksum_digits], "{x:0>8}", .{checksum}) catch unreachable;

    buffer[checksum_digits] = ' ';
    buffer[header_bytes + body_length] = '\n';

    const record = buffer[0 .. header_bytes + body_length + 1];

    assert(std.mem.eql(u8, record_open(record).?, body));

    return record;
}

pub fn record_open(line: []const u8) ?[]const u8 {
    assert(line.len <= std.math.maxInt(u32));

    if (line.len < header_bytes + 2) return null;
    if (line.len > record_bytes_max) return null;
    if (line[checksum_digits] != ' ') return null;
    if (line[line.len - 1] != '\n') return null;

    const body = line[header_bytes .. line.len - 1];

    if (std.mem.findScalar(u8, body, '\n') != null) return null;
    if (!is_lower_hex(line[0..checksum_digits])) return null;

    const stored = std.fmt.parseInt(u32, line[0..checksum_digits], 16) catch unreachable;

    if (stored != Checksum.hash(body)) return null;
    return body;
}

fn is_lower_hex(text: []const u8) bool {
    assert(text.len == checksum_digits);

    for (text) |byte| {
        if (std.ascii.isDigit(byte)) continue;
        if (byte < 'a') return false;
        if (byte > 'f') return false;
    }

    return true;
}

pub const Scanner = struct {
    reader: *std.Io.Reader,
    offset: u64,
    valid_end: u64,
    corrupt_offset: ?u64,
    failure: ?Failure,

    pub const Failure = enum { corrupt, unreadable };

    pub fn init(reader: *std.Io.Reader) Scanner {
        assert(reader.buffer.len >= record_bytes_max);
        assert(reader.seek <= reader.end);

        return .{
            .reader = reader,
            .offset = 0,
            .valid_end = 0,
            .corrupt_offset = null,
            .failure = null,
        };
    }

    pub fn next(scanner: *Scanner) ?[]const u8 {
        assert(scanner.valid_end <= scanner.offset);
        assert(scanner.failure == null);

        for (0..lines_max) |_| {
            const start = scanner.offset;

            const line = scanner.reader.takeDelimiterInclusive('\n') catch |err| switch (err) {
                error.EndOfStream => return null,
                error.ReadFailed => return scanner.fail(.unreadable),
                error.StreamTooLong => {
                    scanner.corrupt_offset = scanner.corrupt_offset orelse start;

                    const skipped = scanner.reader.discardDelimiterInclusive('\n') catch |failure| {
                        switch (failure) {
                            error.EndOfStream => return null,
                            error.ReadFailed => return scanner.fail(.unreadable),
                        }
                    };

                    scanner.offset += skipped;

                    continue;
                },
            };

            scanner.offset += line.len;

            if (record_open(line)) |body| {
                if (scanner.corrupt_offset != null) return scanner.fail(.corrupt);

                scanner.valid_end = scanner.offset;

                return body;
            }

            scanner.corrupt_offset = scanner.corrupt_offset orelse start;
        }

        unreachable;
    }

    fn fail(scanner: *Scanner, failure: Failure) ?[]const u8 {
        assert(scanner.failure == null);
        assert(scanner.valid_end <= scanner.offset);

        scanner.failure = failure;

        return null;
    }
};

test record_seal {
    var buffer: [64]u8 = undefined;

    const body = "{\"kind\":\"label_create\"}";

    @memcpy(buffer[header_bytes..][0..body.len], body);

    const record = record_seal(&buffer, body.len);

    try std.testing.expectEqualStrings(body, record_open(record).?);
    try std.testing.expectEqual(@as(u8, '\n'), record[record.len - 1]);

    var flipped = buffer;

    flipped[header_bytes + 3] ^= 0x01;

    try std.testing.expectEqual(@as(?[]const u8, null), record_open(flipped[0..record.len]));
    try std.testing.expectEqual(@as(?[]const u8, null), record_open(record[0 .. record.len - 1]));
}

test Scanner {
    const allocator = std.testing.allocator;
    const sealed = try test_records(allocator, &.{ "{\"a\":1}", "{\"b\":2}", "{\"c\":3}" });
    defer allocator.free(sealed);

    const second_end = std.mem.findScalarPos(u8, sealed, 0, '\n').? + 1;
    const third_end = std.mem.findScalarPos(u8, sealed, second_end, '\n').? + 1;

    try test_scan(sealed, .{ .records = 3, .end = sealed.len, .corrupt = false });

    try test_scan(
        sealed[0 .. sealed.len - 4],
        .{ .records = 2, .end = third_end, .corrupt = false },
    );

    const corrupted = try allocator.dupe(u8, sealed);
    defer allocator.free(corrupted);

    corrupted[2] ^= 0x10;

    try test_scan(corrupted, .{ .records = 0, .end = 0, .corrupt = true });

    const torn = try allocator.dupe(u8, sealed);
    defer allocator.free(torn);

    torn[sealed.len - 3] ^= 0x10;

    try test_scan(torn, .{ .records = 2, .end = third_end, .corrupt = false });
}

fn test_records(allocator: std.mem.Allocator, bodies: []const []const u8) ![]u8 {
    assert(bodies.len > 0);

    var output: std.Io.Writer.Allocating = .init(allocator);
    errdefer output.deinit();

    var buffer: [256]u8 = undefined;

    for (bodies) |body| {
        @memcpy(buffer[header_bytes..][0..body.len], body);

        try output.writer.writeAll(record_seal(&buffer, @intCast(body.len)));
    }

    return output.toOwnedSlice();
}

const Expectation = struct {
    records: u32,
    end: u64,
    corrupt: bool,
};

fn test_scan(bytes: []const u8, expectation: Expectation) !void {
    assert(bytes.len <= 4 * record_bytes_max);

    const window = try std.testing.allocator.alloc(u8, record_bytes_max);
    defer std.testing.allocator.free(window);

    var source: std.Io.Reader = .fixed(bytes);
    var limited = source.limited(.unlimited, window);
    var scanner = Scanner.init(&limited.interface);
    var count: u32 = 0;

    for (0..bytes.len + 1) |_| {
        const body = scanner.next() orelse break;

        try std.testing.expect(body.len > 0);

        count += 1;
    }

    if (expectation.corrupt) {
        try std.testing.expectEqual(@as(?Scanner.Failure, .corrupt), scanner.failure);

        return;
    }

    try std.testing.expectEqual(@as(?Scanner.Failure, null), scanner.failure);
    try std.testing.expectEqual(expectation.records, count);
    try std.testing.expectEqual(expectation.end, scanner.valid_end);
}
