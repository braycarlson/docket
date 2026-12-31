const std = @import("std");

const assert = std.debug.assert;

const Entry = struct {
    content_type: []const u8,
    immutable: bool,
    path: []const u8,
};

const entries_max: u32 = 256;
const file_bytes_max: u32 = 16 * 1024 * 1024;
const path_bytes_max: u32 = 256;

const types = [_]struct { extension: []const u8, content_type: []const u8 }{
    .{ .extension = ".css", .content_type = "text/css; charset=utf-8" },
    .{ .extension = ".html", .content_type = "text/html; charset=utf-8" },
    .{ .extension = ".ico", .content_type = "image/x-icon" },
    .{ .extension = ".js", .content_type = "text/javascript; charset=utf-8" },
    .{ .extension = ".json", .content_type = "application/json" },
    .{ .extension = ".png", .content_type = "image/png" },
    .{ .extension = ".svg", .content_type = "image/svg+xml" },
    .{ .extension = ".txt", .content_type = "text/plain; charset=utf-8" },
    .{ .extension = ".woff", .content_type = "font/woff" },
    .{ .extension = ".woff2", .content_type = "font/woff2" },
};

pub fn main(init: std.process.Init) !void {
    assert(init.minimal.args.vector.len > 0);
    const arguments = try init.minimal.args.toSlice(init.arena.allocator());

    if (arguments.len != 3) return error.UsageInvalid;

    const io = init.io;
    const allocator = init.arena.allocator();
    const cwd = std.Io.Dir.cwd();

    var input = try cwd.openDir(io, arguments[1], .{ .iterate = true });
    defer input.close(io);

    var output = try cwd.createDirPathOpen(io, arguments[2], .{
        .open_options = .{ .access_sub_paths = true, .follow_symlinks = true, .iterate = false },
        .permissions = .default_dir,
    });

    defer output.close(io);

    const buffer = try allocator.alloc(u8, file_bytes_max);

    var entries: [entries_max]Entry = undefined;
    var paths: [entries_max][path_bytes_max]u8 = undefined;
    var count: u32 = 0;
    var walker = try input.walk(allocator);
    defer walker.deinit();

    for (0..entries_max * 8) |_| {
        const found = try walker.next(io) orelse break;
        if (found.kind != .file) continue;
        if (count == entries_max) return error.EntriesTooMany;

        const bytes = try input.readFile(io, found.path, buffer);
        if (bytes.len == buffer.len) return error.FileTooLong;

        if (std.Io.Dir.path.dirnamePosix(found.path)) |parent| try output.createDirPath(io, parent);

        try output.writeFile(io, .{ .sub_path = found.path, .data = bytes });

        entries[count] = .{
            .content_type = content_type_of(found.path),
            .immutable = std.mem.startsWith(u8, found.path, "assets/"),
            .path = try std.mem.print(&paths[count], "{s}", .{found.path}),
        };

        count += 1;
    }

    if (count == 0) return error.EntriesMissing;

    assert(count <= entries_max);

    std.mem.sort(Entry, entries[0..count], {}, entry_before);

    const source = try source_render(allocator, entries[0..count]);

    try output.writeFile(io, .{ .sub_path = "assets.zig", .data = source });
}

fn content_type_of(path: []const u8) []const u8 {
    assert(path.len > 0);
    assert(types.len > 0);

    for (types) |entry| {
        if (std.mem.endsWith(u8, path, entry.extension)) return entry.content_type;
    }

    return "application/octet-stream";
}

fn entry_before(_: void, left: Entry, right: Entry) bool {
    assert(left.path.len > 0);
    assert(right.path.len > 0);

    return std.mem.order(u8, left.path, right.path) == .lt;
}

fn source_render(allocator: std.mem.Allocator, entries: []const Entry) ![]u8 {
    assert(entries.len > 0);
    assert(entries.len <= entries_max);

    var output: std.Io.Writer.Allocating = .init(allocator);

    try output.writer.writeAll(
        \\pub const File = struct {
        \\    bytes: []const u8,
        \\    content_type: []const u8,
        \\    immutable: bool,
        \\    path: []const u8,
        \\};
        \\
        \\pub const files = [_]File{
        \\
    );

    for (entries) |entry| {
        try output.writer.print(
            \\    .{{
            \\        .bytes = @embedFile("{f}"),
            \\        .content_type = "{s}",
            \\        .immutable = {},
            \\        .path = "/{f}",
            \\    }},
            \\
        , .{
            std.zig.fmtString(entry.path),
            entry.content_type,
            entry.immutable,
            std.zig.fmtString(entry.path),
        });
    }

    try output.writer.writeAll("};\n");

    return output.written();
}
