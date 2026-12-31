const std = @import("std");
const tidy = @import("tidy");

const assert = std.debug.assert;

const Run = struct {
    io: std.Io,
    memory: std.heap.FixedBufferAllocator,
    out: *std.Io.Writer,
    source: []u8,
    totals: Totals,
};

const Totals = struct {
    repairs: [tidy.rules_count]u32,
    read: u32,
    changed: u32,
    formatted: u32,
    failed: u32,
};

const Target = struct {
    directory: std.Io.Dir,
    name: []const u8,
    shown: []const u8,
};

const arguments_max: u32 = 4096;
const entries_max: u32 = 1 << 20;
const memory_bytes: u32 = 128 * tidy.source_bytes_max;
const output_bytes: u32 = 64 * 1024;
const path_bytes_max: u32 = 4096;
const skipped = [_][]const u8{ "zig-out", "zig-pkg" };

pub fn main(init: std.process.Init) !void {
    assert(init.minimal.args.vector.len > 0);
    assert(tidy.rules_count > 0);

    var buffer: [output_bytes]u8 = undefined;
    var stdout = std.Io.File.stdout().writer(init.io, &buffer);
    var arguments = try init.minimal.args.iterateAllocator(init.gpa);
    defer arguments.deinit();

    const source = try init.gpa.alloc(u8, tidy.source_bytes_max + 1);
    defer init.gpa.free(source);

    const memory = try std.posix.mmap(
        null,
        memory_bytes,
        .{ .READ = true, .WRITE = true },
        .{ .TYPE = .PRIVATE, .ANONYMOUS = true },
        -1,
        0,
    );

    defer std.posix.munmap(memory);

    var run: Run = .{
        .io = init.io,
        .memory = .init(memory),
        .out = &stdout.interface,
        .source = source,
        .totals = .{ .repairs = @splat(0), .read = 0, .changed = 0, .formatted = 0, .failed = 0 },
    };

    var named: u32 = 0;

    _ = arguments.skip();

    for (0..arguments_max) |_| {
        const path = arguments.next() orelse break;

        named += 1;

        try path_fix(&run, path);
    }

    if (named == 0) try path_fix(&run, ".");

    try report(&run);
    try run.out.flush();

    if (run.totals.failed > 0) std.process.exit(1);
}

fn path_fix(run: *Run, path: []const u8) !void {
    assert(path.len > 0);
    assert(run.totals.changed <= run.totals.read);

    const cwd = std.Io.Dir.cwd();

    const stat = cwd.statFile(run.io, path, .{ .follow_symlinks = true }) catch |err| {
        try run.out.print("{s}: {s}\n", .{ path, @errorName(err) });

        run.totals.failed += 1;

        return;
    };

    switch (stat.kind) {
        .directory => try tree_fix(run, path),
        else => try file_fix(run, &.{ .directory = cwd, .name = path, .shown = path }),
    }
}

fn tree_fix(run: *Run, root: []const u8) !void {
    assert(root.len > 0);
    assert(run.totals.changed <= run.totals.read);

    var directory = try std.Io.Dir.cwd().openDir(run.io, root, .{ .iterate = true });
    defer directory.close(run.io);

    defer run.memory.reset();

    var walker = try directory.walkSelectively(run.memory.allocator());
    defer walker.deinit();

    for (0..entries_max) |_| {
        const entry = try walker.next(run.io) orelse break;

        switch (entry.kind) {
            .directory => if (entered(entry.basename)) try walker.enter(run.io, entry),
            .file => if (std.mem.endsWith(u8, entry.basename, ".zig")) {
                var shown_buffer: [path_bytes_max]u8 = undefined;

                try file_fix(run, &.{
                    .directory = entry.dir,
                    .name = entry.basename,
                    .shown = try shown_path(&shown_buffer, &.{ .root = root, .path = entry.path }),
                });
            },
            else => {},
        }
    }
}

const Shown = struct {
    root: []const u8,
    path: []const u8,
};

fn shown_path(buffer: *[path_bytes_max]u8, shown: *const Shown) ![]const u8 {
    assert(shown.root.len > 0);
    assert(shown.path.len > 0);

    if (std.mem.eql(u8, shown.root, ".")) return shown.path;

    const root = std.mem.trimEnd(u8, shown.root, "/" ++ std.Io.Dir.path.sep_str);
    return std.mem.print(buffer, "{s}" ++ std.Io.Dir.path.sep_str ++ "{s}", .{ root, shown.path });
}

fn entered(name: []const u8) bool {
    assert(name.len > 0);
    assert(skipped.len > 0);

    if (name[0] == '.') return false;

    for (skipped) |other| {
        if (std.mem.eql(u8, name, other)) return false;
    }

    return true;
}

fn file_fix(run: *Run, target: *const Target) !void {
    assert(target.name.len > 0);
    assert(target.shown.len > 0);

    const bytes = target.directory.readFile(run.io, target.name, run.source) catch |err| {
        return failure_report(run, &.{ .shown = target.shown, .reason = @errorName(err) });
    };

    if (bytes.len == run.source.len) {
        return failure_report(run, &.{ .shown = target.shown, .reason = "is too long" });
    }

    run.source[bytes.len] = 0;

    const source = run.source[0..bytes.len :0];

    var memory: std.heap.FixedBufferAllocator = .init(run.memory.buffer[run.memory.end_index..]);

    const fixed = tidy.Fixed.init(memory.allocator(), source) catch |err| switch (err) {
        error.OutOfMemory => return err,
        error.SyntaxInvalid => return failure_report(run, &.{
            .shown = target.shown,
            .reason = "does not parse",
        }),
        error.SourceTooLong => return failure_report(run, &.{
            .shown = target.shown,
            .reason = "is too long",
        }),
    };

    defer fixed.deinit(memory.allocator());

    run.totals.read += 1;

    if (std.mem.eql(u8, fixed.text, source)) return;

    try file_replace(run.io, target, fixed.text);

    var repaired: u32 = 0;

    for (&run.totals.repairs, fixed.repairs) |*total, count| {
        total.* += count;
        repaired += count;
    }

    run.totals.changed += 1;
    run.totals.formatted += @intFromBool(fixed.formatted);

    const formatted = if (fixed.formatted) ", formatted" else "";

    try run.out.print("{s}: {d} repaired{s}\n", .{ target.shown, repaired, formatted });
}

const Failure = struct {
    shown: []const u8,
    reason: []const u8,
};

fn failure_report(run: *Run, failure: *const Failure) !void {
    assert(failure.shown.len > 0);
    assert(failure.reason.len > 0);

    run.totals.failed += 1;

    try run.out.print("{s}: {s}\n", .{ failure.shown, failure.reason });
}

fn file_replace(io: std.Io, target: *const Target, text: []const u8) !void {
    assert(target.name.len > 0);
    assert(text.len <= tidy.source_bytes_max * 2);

    const stat = try target.directory.statFile(io, target.name, .{ .follow_symlinks = true });

    var atomic = try target.directory.createFileAtomic(io, target.name, .{
        .permissions = stat.permissions,
        .make_path = false,
        .replace = true,
    });

    defer atomic.deinit(io);

    try atomic.file.writeStreamingAll(io, text);
    try atomic.replace(io);
}

fn report(run: *Run) !void {
    assert(run.totals.changed <= run.totals.read);
    assert(run.totals.formatted <= run.totals.changed);

    for (run.totals.repairs, 0..) |count, index| {
        if (count == 0) continue;

        const rule: tidy.Rule = @fromBackingInt(@as(u8, @intCast(index)));

        try run.out.print("{d} {s}\n", .{ count, rule.message() });
    }

    try run.out.print("{d} of {d} files changed, {d} formatted, {d} failed\n", .{
        run.totals.changed,
        run.totals.read,
        run.totals.formatted,
        run.totals.failed,
    });
}
