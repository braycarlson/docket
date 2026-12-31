const std = @import("std");

const assert = std.debug.assert;
const testing = std.testing;
const Ast = std.zig.Ast;
const Node = Ast.Node;
const Token = std.zig.Token;

const Source = struct {
    path: []const u8,
    text: [:0]const u8,
};

const Sources = struct {
    items: [files_max]Source,
    count: u32,

    fn find(sources: *const Sources, path: []const u8) ?u32 {
        assert(sources.count <= files_max);
        assert(path.len > 0);

        for (sources.items[0..sources.count], 0..) |source, position| {
            if (std.mem.eql(u8, source.path, path)) {
                const result: u32 = @intCast(position);

                assert(result < sources.count);

                return result;
            }
        }

        return null;
    }
};

const Directories = struct {
    items: [directories_max][]const u8,
    count: u32,
};

const Tree = struct {
    sources: *const Sources,
    directories: *const Directories,
    separator: u8,
    report: Report,
};

const Tally = struct {
    files: u32,
    layouts: u32,
    imports: u32,
    directories: u32,
};

const Line = struct {
    path: []const u8,
    number: u32,
    report: Report = .printed,
};

const Report = enum { printed, silent };
const directories_max: u32 = 128;
const files_max: u32 = 1024;
const file_bytes_max: u32 = 1024 * 1024;
const function_lines_max: u32 = 70;
const line_columns_max: u32 = 100;
const line_problems_max: u32 = whitespace_problems_max + banned.len + 5;
const path_bytes_max: u32 = 256;
const whitespace_problems_max: u32 = 3;

const banned = [_][]const u8{
    "std.debug" ++ ".assert(",
    " debug" ++ ".assert(",
    "Self = " ++ "@This()",
    "== " ++ "error.",
    "!= " ++ "error.",
    "using" ++ "namespace",
    "@c" ++ "Import",
    "@" ++ "Type(",
    "FIX" ++ "ME",
    "dbg" ++ "(",
};

const allocation = [_][]const u8{
    "std" ++ ".heap",
    "Alloc" ++ "ator",
    "allo" ++ "cator",
    "Array" ++ "List",
    "Hash" ++ "Map",
};

const paths_host = [_][]const u8{
    "path" ++ ".basename(",
    "path" ++ ".componentIterator(",
    "path" ++ ".dirname(",
    "path" ++ ".diskDesignator(",
    "path" ++ ".extension(",
    "path" ++ ".isAbsolute(",
    "path" ++ ".isSep(",
    "path" ++ ".join(",
    "path" ++ ".joinZ(",
    "path" ++ ".parsePath(",
    "path" ++ ".relative(",
    "path" ++ ".relativeAlloc(",
    "path" ++ ".resolve(",
    "path" ++ ".resolveAlloc(",
    "path" ++ ".stem(",
};

const registries = [_][]const u8{
    "src/unit_tests.zig",
};

const entry_points = [_][]const u8{
    "src/fuzz_tests.zig",
    "src/main.zig",
    "src/simulation.zig",
};

const roots = [_][]const u8{
    "src",
    "tools",
};

test "tidy" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();

    const tree = try tree_read(arena.allocator());
    const tally = try tree_check(arena.allocator(), &tree);

    if (tally.layouts > 0) {
        std.debug.print("tidy: zig build tidy-fix repairs the whitespace\n", .{});
    }

    try testing.expectEqual(std.mem.zeroes(Tally), tally);
}

fn tree_read(allocator: std.mem.Allocator) !Tree {
    assert(roots.len > 0);
    assert(files_max > 0);

    const sources = try allocator.create(Sources);
    const directories = try allocator.create(Directories);

    sources.count = 0;
    directories.count = 0;

    for (roots) |root| try tree_collect(allocator, sources, root);

    try root_collect(allocator, sources);
    try directories_collect(allocator, directories);

    assert(sources.count > 0);

    return .{
        .sources = sources,
        .directories = directories,
        .separator = std.Io.Dir.path.sep,
        .report = .printed,
    };
}

fn tree_check(allocator: std.mem.Allocator, tree: *const Tree) !Tally {
    assert(tree.sources.count > 0);
    assert(tree.directories.count <= directories_max);

    const portable = try tree_portable(allocator, tree);

    var tally = std.mem.zeroes(Tally);

    for (portable.sources.items[0..portable.sources.count]) |*source| {
        tally.files += try file_check(allocator, source);
        tally.layouts += try layout_check(allocator, source);
    }

    tally.imports = try imports_check(allocator, &portable);
    tally.directories = try directories_check(allocator, &portable);

    return tally;
}

fn tree_portable(allocator: std.mem.Allocator, tree: *const Tree) !Tree {
    assert(tree.sources.count <= files_max);
    assert(tree.directories.count <= directories_max);

    const sources = try allocator.create(Sources);
    const directories = try allocator.create(Directories);

    sources.count = tree.sources.count;
    directories.count = tree.directories.count;

    for (0..sources.count) |position| {
        const source = tree.sources.items[position];
        const path = try allocator.dupe(u8, source.path);

        path_portable(path, tree.separator);

        sources.items[position] = .{ .path = path, .text = source.text };
    }

    for (0..directories.count) |position| {
        const path = try allocator.dupe(u8, tree.directories.items[position]);

        path_portable(path, tree.separator);

        directories.items[position] = path;
    }

    std.mem.sort(Source, sources.items[0..sources.count], {}, source_before);

    return .{
        .sources = sources,
        .directories = directories,
        .separator = '/',
        .report = tree.report,
    };
}

fn source_before(_: void, left: Source, right: Source) bool {
    assert(left.path.len > 0);
    assert(right.path.len > 0);

    return std.mem.order(u8, left.path, right.path) == .lt;
}

fn tree_collect(allocator: std.mem.Allocator, sources: *Sources, root: []const u8) !void {
    assert(root.len > 0);
    assert(sources.count <= files_max);

    var directory = try std.Io.Dir.cwd().openDir(testing.io, root, .{ .iterate = true });
    defer directory.close(testing.io);

    var walker = try directory.walk(allocator);
    defer walker.deinit();

    for (0..files_max * 8) |_| {
        const entry = try walker.next(testing.io) orelse break;

        if (entry.kind != .file) continue;
        if (!collected(entry.path)) continue;

        const path = try std.mem.join(allocator, std.Io.Dir.path.sep_str, &.{ root, entry.path });

        try source_add(allocator, sources, &.{
            .directory = directory,
            .name = entry.path,
            .path = path,
        });
    }
}

fn root_collect(allocator: std.mem.Allocator, sources: *Sources) !void {
    assert(sources.count <= files_max);
    assert(files_max > 0);

    var directory = try std.Io.Dir.cwd().openDir(testing.io, ".", .{ .iterate = true });
    defer directory.close(testing.io);

    var iterator = directory.iterate();

    for (0..files_max * 8) |_| {
        const entry = try iterator.next(testing.io) orelse break;

        if (entry.kind != .file) continue;
        if (!collected(entry.name)) continue;

        try source_add(allocator, sources, &.{
            .directory = directory,
            .name = entry.name,
            .path = try allocator.dupe(u8, entry.name),
        });
    }
}

fn directories_collect(allocator: std.mem.Allocator, directories: *Directories) !void {
    assert(directories.count == 0);
    assert(directories_max > 0);

    var directory = try std.Io.Dir.cwd().openDir(testing.io, "src", .{ .iterate = true });
    defer directory.close(testing.io);

    var walker = try directory.walk(allocator);
    defer walker.deinit();

    for (0..files_max * 8) |_| {
        const entry = try walker.next(testing.io) orelse break;

        if (entry.kind != .directory) continue;
        if (directories.count == directories_max) return error.DirectoriesTooMany;

        directories.items[directories.count] = try allocator.dupe(u8, entry.path);
        directories.count += 1;
    }
}

const Found = struct {
    directory: std.Io.Dir,
    name: []const u8,
    path: []const u8,
};

fn source_add(allocator: std.mem.Allocator, sources: *Sources, found: *const Found) !void {
    assert(found.name.len > 0);
    assert(found.path.len > 0);

    if (sources.count == files_max) return error.FilesTooMany;

    const text = try found.directory.readFileAllocOptions(
        testing.io,
        found.name,
        allocator,
        .limited(file_bytes_max),
        .of(u8),
        0,
    );

    sources.items[sources.count] = .{ .path = found.path, .text = text };
    sources.count += 1;
}

fn collected(name: []const u8) bool {
    assert(name.len > 0);
    assert(name.len <= path_bytes_max);

    if (std.mem.endsWith(u8, name, ".zig")) return true;
    return std.mem.endsWith(u8, name, ".md");
}

fn path_portable(path: []u8, separator: u8) void {
    assert(path.len > 0);
    assert(separator != 0);

    std.mem.replaceScalar(u8, path, separator, '/');

    if (separator != '/') assert(std.mem.findScalar(u8, path, separator) == null);
}

fn file_check(allocator: std.mem.Allocator, source: *const Source) !u32 {
    assert(source.path.len > 0);
    assert(source.text.len <= file_bytes_max);

    if (std.mem.endsWith(u8, source.path, ".md")) return markdown_check(source);

    const lines_count = std.mem.countScalar(u8, source.text, '\n') + 1;

    var problems: u32 = 0;

    problems += shape_check(source, .printed);
    problems += lines_check(source);
    problems += try functions_check(allocator, source);
    problems += name_check(source);

    assert(problems <= 1 + lines_count * line_problems_max);

    return problems;
}

fn problem(line: *const Line, message: []const u8) u32 {
    assert(line.path.len > 0);
    assert(message.len > 0);

    if (line.report == .printed) {
        std.debug.print("tidy: {s}:{d}: {s}\n", .{ line.path, line.number, message });
    }

    return 1;
}

fn shape_check(source: *const Source, report: Report) u32 {
    assert(source.path.len > 0);
    assert(source.text.len <= file_bytes_max);

    const location: Line = .{ .path = source.path, .number = 0, .report = report };

    if (source.text.len == 0) return problem(&location, "the file is empty");
    const last = source.text[source.text.len - 1];

    if (last != '\n') return problem(&location, "the file lacks a final newline");

    if (source.text.len >= 2) {
        const before = source.text[source.text.len - 2];

        if (before == '\n') return problem(&location, "the file ends in a blank line");
    }

    const basename = std.Io.Dir.path.basenamePosix(source.path);

    for (basename) |byte| {
        if (std.ascii.isUpper(byte)) return problem(&location, "the file name is not snake_case");
    }

    return 0;
}

fn lines_check(source: *const Source) u32 {
    assert(source.path.len > 0);
    assert(source.text.len <= file_bytes_max);

    var problems: u32 = 0;
    var lines = std.mem.splitScalar(u8, source.text, '\n');
    var number: u32 = 0;
    var tests_started = false;

    const exempt = allocation_exempt(source.path);

    for (0..source.text.len + 1) |_| {
        const line = lines.next() orelse break;

        number += 1;

        const location: Line = .{ .path = source.path, .number = number };

        if (std.mem.startsWith(u8, line, "test ")) tests_started = true;

        problems += line_check(&location, line);

        if (!exempt) {
            if (!tests_started) problems += allocation_check(&location, line);
        }
    }

    assert(problems <= number * line_problems_max);

    return problems;
}

fn line_check(location: *const Line, line: []const u8) u32 {
    assert(location.path.len > 0);
    assert(location.number > 0);
    assert(line.len <= file_bytes_max);

    var problems = whitespace_check(location, line);

    const columns = std.unicode.utf8CountCodepoints(line) catch line.len;

    if (columns > line_columns_max) {
        const link = std.mem.find(u8, line, "https://") != null;

        if (!link) problems += problem(location, "over 100 columns");
    }

    for (banned) |pattern| {
        if (std.mem.find(u8, line, pattern) != null) problems += problem(location, pattern);
    }

    if (comment_has(line)) problems += problem(location, "a comment");

    assert(problems <= line_problems_max);

    return problems;
}

fn whitespace_check(location: *const Line, line: []const u8) u32 {
    assert(location.path.len > 0);
    assert(line.len <= file_bytes_max);

    var problems: u32 = 0;

    if (std.mem.findScalar(u8, line, '\t') != null) problems += problem(location, "a tab");
    if (std.mem.findScalar(u8, line, '\r') != null) problems += problem(location, "a return");
    if (std.mem.endsWith(u8, line, " ")) problems += problem(location, "trailing whitespace");

    assert(problems <= whitespace_problems_max);

    return problems;
}

fn comment_has(line: []const u8) bool {
    assert(line.len <= file_bytes_max);
    assert(file_bytes_max > 0);

    const trimmed = std.mem.trimStart(u8, line, " ");
    if (std.mem.startsWith(u8, trimmed, "\\\\")) return false;

    var quote: ?u8 = null;
    var escaped = false;

    for (line, 0..) |byte, position| {
        if (quote) |opening| {
            if (escaped) {
                escaped = false;
            } else if (byte == '\\') {
                escaped = true;
            } else if (byte == opening) {
                quote = null;
            } else {
                assert(byte != opening);
            }

            continue;
        }

        if (byte == '"') quote = '"';
        if (byte == '\'') quote = '\'';
        if (byte != '/') continue;

        if (position + 1 < line.len) {
            if (line[position + 1] == '/') return true;
        }
    }

    return false;
}

fn allocation_exempt(path: []const u8) bool {
    assert(path.len > 0);
    assert(path.len <= path_bytes_max);

    if (!std.mem.startsWith(u8, path, "src/")) return true;
    if (std.mem.startsWith(u8, path, "src/testing/")) return true;
    if (std.mem.endsWith(u8, path, "_tests.zig")) return true;
    if (std.mem.endsWith(u8, path, "_fuzz.zig")) return true;
    if (std.mem.eql(u8, path, "src/tidy.zig")) return true;

    return false;
}

fn allocation_check(location: *const Line, line: []const u8) u32 {
    assert(location.path.len > 0);
    assert(line.len <= file_bytes_max);

    for (allocation) |pattern| {
        if (std.mem.find(u8, line, pattern) != null) return problem(location, "an allocation");
    }

    return 0;
}

fn functions_check(allocator: std.mem.Allocator, source: *const Source) !u32 {
    assert(source.path.len > 0);
    assert(source.text.len <= file_bytes_max);

    const lines = try allocator.alloc([]const u8, std.mem.countScalar(u8, source.text, '\n') + 1);

    var problems: u32 = 0;
    var count: u32 = 0;
    var iterator = std.mem.splitScalar(u8, source.text, '\n');

    for (lines) |*line| {
        line.* = iterator.next() orelse break;
        count += 1;
    }

    assert(count <= lines.len);

    for (lines[0..count], 0..) |line, start| {
        const trimmed = std.mem.trimStart(u8, line, " ");
        const private = std.mem.startsWith(u8, trimmed, "fn ");

        if (!private) {
            const public = std.mem.startsWith(u8, trimmed, "pub fn ");

            if (!public) continue;
        }

        if (std.mem.endsWith(u8, line, ") type {")) continue;

        const name = trimmed[std.mem.find(u8, trimmed, "fn ").? + "fn ".len ..];

        if (std.mem.startsWith(u8, name, "(")) continue;

        const indent = line.len - trimmed.len;
        const end = closing_of(lines[0..count], @intCast(start), indent) orelse continue;
        const location: Line = .{ .path = source.path, .number = @intCast(start + 1) };

        if (end - start + 1 > function_lines_max) problems += problem(&location, "a long function");
    }

    assert(problems <= count);

    return problems;
}

fn closing_of(lines: []const []const u8, start: u32, indent: usize) ?u32 {
    assert(start < lines.len);
    assert(indent <= lines[start].len);

    for (lines[start + 1 ..], start + 1..) |line, position| {
        if (line.len != indent + 1) continue;
        if (line[indent] != '}') continue;

        const leading = std.mem.trimStart(u8, line, " ");

        if (leading.len == 1) {
            const result: u32 = @intCast(position);

            assert(result > start);

            return result;
        }
    }

    return null;
}

fn name_check(source: *const Source) u32 {
    assert(source.path.len > 0);
    assert(source.text.len <= file_bytes_max);

    var problems: u32 = 0;
    var lines = std.mem.splitScalar(u8, source.text, '\n');
    var number: u32 = 0;

    for (0..source.text.len + 1) |_| {
        const line = lines.next() orelse break;

        number += 1;

        const marker = std.mem.find(u8, line, "fn ") orelse continue;
        const rest = line[marker + 3 ..];

        if (rest.len == 0) continue;
        if (!std.ascii.isUpper(rest[0])) continue;
        if (!std.mem.endsWith(u8, line, ") type {")) continue;

        const open = std.mem.findScalar(u8, rest, '(') orelse continue;

        if (!std.mem.endsWith(u8, rest[0..open], "Type")) {
            const location: Line = .{ .path = source.path, .number = number };

            problems += problem(&location, "a type function not ending in Type");
        }
    }

    assert(problems <= number);

    return problems;
}

fn markdown_check(source: *const Source) u32 {
    assert(source.path.len > 0);
    assert(std.mem.endsWith(u8, source.path, ".md"));

    const location: Line = .{ .path = source.path, .number = 0 };

    if (source.text.len == 0) return problem(&location, "the file is empty");

    if (source.text[source.text.len - 1] != '\n') {
        return problem(&location, "the file lacks a final newline");
    }

    var problems: u32 = 0;
    var lines = std.mem.splitScalar(u8, source.text, '\n');
    var number: u32 = 0;

    for (0..source.text.len + 1) |_| {
        const line = lines.next() orelse break;

        number += 1;
        problems += whitespace_check(&.{ .path = source.path, .number = number }, line);
    }

    assert(problems <= number * whitespace_problems_max);

    return problems;
}

fn imports_check(allocator: std.mem.Allocator, tree: *const Tree) !u32 {
    assert(tree.sources.count > 0);
    assert(tree.separator == '/');

    const sources = tree.sources;

    var problems: u32 = 0;
    var problems_max: u64 = 0;

    const reached = try allocator.alloc(bool, sources.count);
    const tested = try allocator.alloc(bool, sources.count);

    @memset(reached, false);
    @memset(tested, false);

    try tested_reach(allocator, sources, tested);

    for (registries ++ entry_points) |entry| try reach(allocator, sources, entry, reached);

    for (sources.items[0..sources.count], 0..) |*source, position| {
        if (!std.mem.startsWith(u8, source.path, "src/")) continue;
        if (!std.mem.endsWith(u8, source.path, ".zig")) continue;

        const location: Line = .{ .path = source.path, .number = 1, .report = tree.report };

        if (!reached[position]) problems += problem(&location, "a file no entry point imports");

        if (std.mem.find(u8, source.text, "\ntest ") != null) {
            if (!tested[position]) problems += problem(&location, "tests no registry runs");
        }

        problems += try through_roots_check(allocator, source, tree.report);
        problems_max += 2 + std.mem.count(u8, source.text, "@import(");
    }

    assert(problems <= problems_max);

    return problems;
}

fn reach(
    allocator: std.mem.Allocator,
    sources: *const Sources,
    start: []const u8,
    marks: []bool,
) !void {
    assert(marks.len == sources.count);
    assert(start.len > 0);

    const queue = try allocator.alloc(u32, sources.count);

    var head: u32 = 0;
    var tail: u32 = 0;

    const first = sources.find(start) orelse return;

    marks[first] = true;
    queue[tail] = first;
    tail += 1;

    for (0..sources.count) |_| {
        if (head == tail) break;

        const current = sources.items[queue[head]];

        head += 1;

        var imports = Imports.init(current.text);

        for (0..current.text.len) |_| {
            const target = imports.next() orelse break;
            const reference: Reference = .{ .importer = current.path, .target = target };
            const resolved = try resolve(allocator, &reference);
            const found = sources.find(resolved) orelse continue;

            if (marks[found]) continue;

            marks[found] = true;
            queue[tail] = found;
            tail += 1;
        }
    }
}

fn tested_reach(allocator: std.mem.Allocator, sources: *const Sources, marks: []bool) !void {
    assert(marks.len == sources.count);
    assert(registries.len > 0);

    const queue = try allocator.alloc(u32, sources.count);

    var head: u32 = 0;
    var tail: u32 = 0;

    for (registries) |registry| {
        const found = sources.find(registry) orelse continue;

        marks[found] = true;
        queue[tail] = found;
        tail += 1;
    }

    for (0..sources.count) |_| {
        if (head == tail) break;

        const current = &sources.items[queue[head]];

        var lines = std.mem.splitScalar(u8, current.text, '\n');

        head += 1;

        for (0..current.text.len + 1) |_| {
            const line = lines.next() orelse break;
            const target = try test_target(allocator, sources, current, line);

            const path = switch (target) {
                .none => continue,
                .path => |path| path,
            };

            const found = sources.find(path) orelse continue;
            if (marks[found]) continue;

            marks[found] = true;
            queue[tail] = found;
            tail += 1;
        }
    }
}

const Target = union(enum) {
    none,
    path: []const u8,
};

fn test_target(
    allocator: std.mem.Allocator,
    sources: *const Sources,
    source: *const Source,
    line: []const u8,
) !Target {
    assert(source.path.len > 0);
    assert(line.len <= file_bytes_max);

    const trimmed = std.mem.trim(u8, line, " ");
    if (!std.mem.startsWith(u8, trimmed, "_ = ")) return .none;
    if (!std.mem.endsWith(u8, trimmed, ";")) return .none;

    const expression = trimmed["_ = ".len .. trimmed.len - 1];
    const marker = "@import(\"";

    if (!std.mem.startsWith(u8, expression, marker)) {
        const bound = binding_of(source, expression) orelse return .none;
        return .{ .path = try resolve(allocator, &.{ .importer = source.path, .target = bound }) };
    }

    const name_end = std.mem.findScalarPos(u8, expression, marker.len, '"') orelse return .none;
    const name = expression[marker.len..name_end];
    const imported = try resolve(allocator, &.{ .importer = source.path, .target = name });
    const member = expression[name_end + "\")".len ..];

    if (member.len == 0) return .{ .path = imported };
    if (member[0] != '.') return .none;

    const owner = &sources.items[sources.find(imported) orelse return .none];
    const bound = binding_of(owner, member[1..]) orelse return .none;

    return .{ .path = try resolve(allocator, &.{ .importer = owner.path, .target = bound }) };
}

fn binding_of(source: *const Source, name: []const u8) ?[]const u8 {
    assert(source.text.len <= file_bytes_max);
    assert(name.len > 0);

    const marker = " = @import(\"";

    var lines = std.mem.splitScalar(u8, source.text, '\n');

    for (0..source.text.len + 1) |_| {
        const line = lines.next() orelse return null;
        const trimmed = std.mem.trimStart(u8, line, " ");
        const public = std.mem.startsWith(u8, trimmed, "pub ");
        const declaration = if (public) trimmed["pub ".len..] else trimmed;

        if (!std.mem.startsWith(u8, declaration, "const ")) continue;

        const rest = declaration["const ".len..];

        if (!std.mem.startsWith(u8, rest, name)) continue;
        if (!std.mem.startsWith(u8, rest[name.len..], marker)) continue;

        const after = rest[name.len + marker.len ..];
        const end = std.mem.findScalar(u8, after, '"') orelse continue;

        return after[0..end];
    }

    return null;
}

const Imports = struct {
    text: []const u8,
    position: usize,

    fn init(text: []const u8) Imports {
        assert(text.len <= file_bytes_max);
        assert(file_bytes_max > 0);

        return .{ .text = text, .position = 0 };
    }

    fn next(imports: *Imports) ?[]const u8 {
        assert(imports.position <= imports.text.len);
        assert(imports.text.len <= file_bytes_max);

        const marker = "@import(\"";
        const text = imports.text;

        for (0..text.len) |_| {
            const start = std.mem.findPos(u8, text, imports.position, marker) orelse return null;
            const name_start = start + marker.len;
            const name_end = std.mem.findScalarPos(u8, text, name_start, '"') orelse return null;

            imports.position = name_end;

            const name = text[name_start..name_end];

            if (std.mem.endsWith(u8, name, ".zig")) return name;
        }

        return null;
    }
};

const Reference = struct {
    importer: []const u8,
    target: []const u8,
};

fn resolve(allocator: std.mem.Allocator, reference: *const Reference) ![]const u8 {
    assert(reference.importer.len > 0);
    assert(reference.target.len > 0);

    const directory = std.Io.Dir.path.dirnamePosix(reference.importer) orelse ".";
    return std.Io.Dir.path.resolveAllocPosix(allocator, &.{ directory, reference.target });
}

fn through_roots_check(allocator: std.mem.Allocator, source: *const Source, report: Report) !u32 {
    assert(source.path.len > 0);
    assert(source.text.len <= file_bytes_max);

    if (import_exempt(source.path)) return 0;

    var problems: u32 = 0;
    var imports = Imports.init(source.text);

    const own = std.Io.Dir.path.dirnamePosix(source.path) orelse ".";

    for (0..source.text.len) |_| {
        const target = imports.next() orelse break;
        const resolved = try resolve(allocator, &.{ .importer = source.path, .target = target });
        const directory = std.Io.Dir.path.dirnamePosix(resolved) orelse continue;

        if (std.mem.eql(u8, directory, "src")) continue;
        if (std.mem.startsWith(u8, directory, "src/testing")) continue;
        if (std.mem.startsWith(u8, own, directory)) continue;

        const root = try std.mem.concat(allocator, u8, &.{ directory, ".zig" });

        if (std.mem.startsWith(u8, source.path, directory)) continue;
        if (std.mem.eql(u8, source.path, root)) continue;

        const location: Line = .{ .path = source.path, .number = 1, .report = report };

        problems += problem(&location, "an import past a directory root");
    }

    assert(problems <= std.mem.count(u8, source.text, "@import("));

    return problems;
}

fn import_exempt(path: []const u8) bool {
    assert(path.len > 0);
    assert(path.len <= path_bytes_max);

    if (!std.mem.startsWith(u8, path, "src/")) return true;
    if (std.mem.startsWith(u8, path, "src/testing/")) return true;
    if (std.mem.endsWith(u8, path, "_tests.zig")) return true;
    if (std.mem.endsWith(u8, path, "_fuzz.zig")) return true;

    return false;
}

fn directories_check(allocator: std.mem.Allocator, tree: *const Tree) !u32 {
    assert(tree.directories.count <= directories_max);
    assert(tree.separator == '/');

    var problems: u32 = 0;

    for (tree.directories.items[0..tree.directories.count]) |nested| {
        if (std.mem.startsWith(u8, nested, "testing")) continue;

        const root = try std.mem.concat(allocator, u8, &.{ "src/", nested, ".zig" });

        if (tree.sources.find(root) != null) continue;

        const path = try std.mem.concat(allocator, u8, &.{ "src/", nested });
        const location: Line = .{ .path = path, .number = 0, .report = tree.report };

        problems += problem(&location, "a directory without a root file beside it");
    }

    assert(problems <= tree.directories.count);

    return problems;
}

pub const Rule = enum(u8) {
    block_blank,
    blank_run,
    fence,
    cleanup_break,
    cleanup_weld,
    declaration_weld,
    declaration_keywords,
    declaration_break,
    band_break,
    field_weld,
    call_break,
    return_break,
    return_weld,
    statements_line,
    statement_compound,
    list_filled,

    pub fn message(rule: Rule) []const u8 {
        assert(@backingInt(rule) < rules_count);
        assert(rules_count <= @bitSizeOf(Fired));

        return switch (rule) {
            .block_blank => "a blank line after a block header",
            .blank_run => "a second blank line in a row",
            .fence => "no blank line above, where a statement spans several lines",
            .cleanup_break => "no blank line above, after a cleanup",
            .cleanup_weld => "a blank line between a declaration and its cleanup",
            .declaration_weld => "a blank line between declarations of one keyword and visibility",
            .declaration_keywords => "no blank line above, where the keyword or visibility changes",
            .declaration_break => "no blank line above, after a declaration group",
            .band_break => "no blank line above, between the imports and the constants",
            .field_weld => "a blank line between two fields",
            .call_break => "no blank line above, between a call and control flow",
            .return_break => "no blank line above a return that closes a paragraph",
            .return_weld => "a blank line between a return and the lone line that feeds it",
            .statements_line => "two statements on one line",
            .statement_compound => "control flow nested in a single-line statement",
            .list_filled => "a wrapped list with two elements on one line",
        };
    }

    fn bit(rule: Rule) Fired {
        assert(@backingInt(rule) < rules_count);
        assert(rules_count <= @bitSizeOf(Fired));

        const result = @as(Fired, 1) << @intCast(@backingInt(rule));

        assert(@popCount(result) == 1);

        return result;
    }
};

pub const rules_count: u32 = @typeInfo(Rule).@"enum".field_names.len;

pub const Finding = struct {
    line: u32,
    rule: Rule,
};

pub const FixError = error{ OutOfMemory, SyntaxInvalid, SourceTooLong };
pub const source_bytes_max: u32 = 16 * 1024 * 1024;

const Fired = u32;
const Verdict = enum(u8) { free, open, closed };

const Mark = struct {
    verdict: Verdict,
    rule: Rule,

    const free: Mark = .{ .verdict = .free, .rule = .fence };

    fn open(rule: Rule) Mark {
        assert(@backingInt(rule) < rules_count);
        assert(rule != .blank_run);

        return .{ .verdict = .open, .rule = rule };
    }

    fn closed(rule: Rule) Mark {
        assert(@backingInt(rule) < rules_count);
        assert(rule != .fence);

        return .{ .verdict = .closed, .rule = rule };
    }
};

const Kind = enum(u8) {
    constant,
    variable,
    assignment,
    assertion,
    call,
    discard,
    branch,
    loop,
    choice,
    block,
    cleanup,
    exit_return,
    exit_break,
    exit_continue,
    field,
    other,

    fn declares(kind: Kind) bool {
        assert(@backingInt(kind) <= @backingInt(Kind.other));
        assert(@backingInt(Kind.constant) < @backingInt(Kind.variable));

        return switch (kind) {
            .constant, .variable => true,
            else => false,
        };
    }

    fn calls(kind: Kind) bool {
        assert(@backingInt(kind) <= @backingInt(Kind.other));
        assert(@backingInt(Kind.assertion) < @backingInt(Kind.call));

        return switch (kind) {
            .assertion, .call => true,
            else => false,
        };
    }

    fn controls(kind: Kind) bool {
        assert(@backingInt(kind) <= @backingInt(Kind.other));
        assert(@backingInt(Kind.branch) < @backingInt(Kind.choice));

        return switch (kind) {
            .branch, .loop, .choice => true,
            else => false,
        };
    }

    fn exits(kind: Kind) bool {
        assert(@backingInt(kind) <= @backingInt(Kind.other));
        assert(@backingInt(Kind.exit_return) < @backingInt(Kind.exit_continue));

        return switch (kind) {
            .exit_return, .exit_break, .exit_continue => true,
            else => false,
        };
    }

    fn leaves(kind: Kind) bool {
        assert(@backingInt(kind) <= @backingInt(Kind.other));
        assert(@backingInt(Kind.exit_return) < @backingInt(Kind.exit_break));

        return switch (kind) {
            .exit_return, .exit_break => true,
            else => false,
        };
    }
};

const Statement = struct {
    node: Node.Index,
    kind: Kind,
    body: Kind,
    documented: bool,
    public: bool,
    token_first: u32,
    token_last: u32,
    line_first: u32,
    line_last: u32,

    fn spans(statement: *const Statement) bool {
        assert(statement.line_first <= statement.line_last);
        assert(statement.token_first <= statement.token_last);

        return statement.line_last > statement.line_first;
    }
};

const Pair = struct {
    above: *const Statement,
    below: *const Statement,
    before: []const Node.Index,
    lone: bool,
    banded: bool,
};

const Scope = enum(u8) { block, module, type };

const List = struct {
    nodes: []const Node.Index,
    scope: Scope,
};

const Text = struct {
    bytes: []const u8,
    starts: []const u32,

    fn init(allocator: std.mem.Allocator, bytes: []const u8) error{OutOfMemory}!Text {
        assert(bytes.len <= source_bytes_max);
        assert(source_bytes_max < std.math.maxInt(u32));

        const newlines = std.mem.countScalar(u8, bytes, '\n');
        const finished = bytes.len == 0 or bytes[bytes.len - 1] == '\n';
        const starts = try allocator.alloc(u32, newlines + 1 + @intFromBool(!finished));

        var count: u32 = 1;

        starts[0] = 0;

        for (bytes, 0..) |byte, offset| {
            if (byte != '\n') continue;

            starts[count] = @intCast(offset + 1);
            count += 1;
        }

        if (!finished) starts[count] = @intCast(bytes.len);

        assert(starts[starts.len - 1] == bytes.len);

        return .{ .bytes = bytes, .starts = starts };
    }

    fn deinit(text: *const Text, allocator: std.mem.Allocator) void {
        assert(text.starts.len > 0);
        assert(text.starts[0] == 0);

        allocator.free(text.starts);
    }

    fn lines_count(text: *const Text) u32 {
        assert(text.starts.len > 0);
        assert(text.starts[text.starts.len - 1] == text.bytes.len);

        return @intCast(text.starts.len - 1);
    }

    fn line(text: *const Text, index: u32) []const u8 {
        assert(index < text.lines_count());
        assert(text.starts[index] <= text.starts[index + 1]);

        const whole = text.bytes[text.starts[index]..text.starts[index + 1]];
        const result = std.mem.trimEnd(u8, whole, "\r\n");

        assert(result.len <= whole.len);

        return result;
    }

    fn blank(text: *const Text, index: u32) bool {
        assert(index < text.lines_count());
        assert(text.bytes.len <= source_bytes_max);

        return std.mem.trim(u8, text.line(index), " \t").len == 0;
    }
};

const Syntax = struct {
    ast: *const Ast,
    text: *const Text,
    token_lines: []const u32,
    line_tails: []const Token.Tag,

    fn init(
        allocator: std.mem.Allocator,
        ast: *const Ast,
        text: *const Text,
    ) error{OutOfMemory}!Syntax {
        assert(ast.tokens.len > 0);
        assert(text.bytes.len == ast.source.len);

        const count = text.lines_count();
        const token_lines = try allocator.alloc(u32, ast.tokens.len);
        errdefer allocator.free(token_lines);

        const line_tails = try allocator.alloc(Token.Tag, count + 1);

        var line: u32 = 0;

        @memset(line_tails, .invalid);

        for (ast.tokens.items(.start), ast.tokens.items(.tag), token_lines) |start, tag, *slot| {
            for (line..count) |_| {
                if (text.starts[line + 1] > start) break;

                line += 1;
            }

            slot.* = line;
            line_tails[line] = tag;
        }

        assert(line <= count);

        return .{ .ast = ast, .text = text, .token_lines = token_lines, .line_tails = line_tails };
    }

    fn deinit(syntax: *const Syntax, allocator: std.mem.Allocator) void {
        assert(syntax.token_lines.len == syntax.ast.tokens.len);
        assert(syntax.line_tails.len == syntax.text.lines_count() + 1);

        allocator.free(syntax.token_lines);
        allocator.free(syntax.line_tails);
    }
};

const Layout = struct {
    marks: []Mark,
    spots: []Fired,

    fn init(allocator: std.mem.Allocator, syntax: *const Syntax) error{OutOfMemory}!Layout {
        assert(syntax.token_lines.len == syntax.ast.tokens.len);
        assert(syntax.ast.errors.len == 0);

        const count = syntax.text.lines_count() + 1;
        const marks = try allocator.alloc(Mark, count);
        errdefer allocator.free(marks);

        const spots = try allocator.alloc(Fired, count);
        const layout: Layout = .{ .marks = marks, .spots = spots };

        @memset(marks, Mark.free);
        @memset(spots, 0);

        lists_mark(syntax, &layout);

        return layout;
    }

    fn deinit(layout: *const Layout, allocator: std.mem.Allocator) void {
        assert(layout.marks.len > 0);
        assert(layout.marks.len == layout.spots.len);

        allocator.free(layout.marks);
        allocator.free(layout.spots);
    }
};

pub const Findings = struct {
    fired: []Fired,
    line: u32,
    rule: u32,

    pub fn init(allocator: std.mem.Allocator, source: [:0]const u8) FixError!Findings {
        assert(source_bytes_max > 0);
        assert(rules_count <= @bitSizeOf(Fired));

        if (source.len > source_bytes_max) return error.SourceTooLong;

        var ast = try Ast.parse(allocator, source, .{ .mode = .zig, .recover = false });
        defer ast.deinit(allocator);

        if (ast.errors.len > 0) return error.SyntaxInvalid;

        const text: Text = try .init(allocator, source);
        defer text.deinit(allocator);

        const syntax: Syntax = try .init(allocator, &ast, &text);
        defer syntax.deinit(allocator);

        const layout: Layout = try .init(allocator, &syntax);
        defer layout.deinit(allocator);

        const fired = try allocator.alloc(Fired, text.lines_count());

        for (fired, 0..) |*slot, line| slot.* = line_fired(&syntax, &layout, @intCast(line));

        return .{ .fired = fired, .line = 0, .rule = 0 };
    }

    pub fn deinit(findings: *const Findings, allocator: std.mem.Allocator) void {
        assert(findings.line <= findings.fired.len);
        assert(findings.rule <= rules_count);

        allocator.free(findings.fired);
    }

    pub fn bound(findings: *const Findings) u32 {
        assert(findings.line <= findings.fired.len);
        assert(findings.rule <= rules_count);

        const result: u32 = @intCast(findings.fired.len * rules_count);

        assert(result >= findings.fired.len);

        return result;
    }

    pub fn next(findings: *Findings) ?Finding {
        assert(findings.line <= findings.fired.len);
        assert(findings.rule <= rules_count);

        for (findings.line..findings.fired.len) |line| {
            for (findings.rule..rules_count) |index| {
                const rule: Rule = @fromBackingInt(@as(u8, @intCast(index)));

                if (findings.fired[line] & rule.bit() == 0) continue;

                findings.line = @intCast(line);
                findings.rule = @intCast(index + 1);

                return .{ .line = @intCast(line + 1), .rule = rule };
            }

            findings.rule = 0;
        }

        findings.line = @intCast(findings.fired.len);

        return null;
    }
};

pub const Fixed = struct {
    text: [:0]u8,
    repairs: [rules_count]u32,
    formatted: bool,

    pub fn init(allocator: std.mem.Allocator, source: [:0]const u8) FixError!Fixed {
        assert(source_bytes_max > 0);
        assert(rules_count > 0);

        if (source.len > source_bytes_max) return error.SourceTooLong;

        const canonical: Canonical = try .init(allocator, source);
        defer canonical.deinit(allocator);

        var ast = try Ast.parse(allocator, canonical.text, .{ .mode = .zig, .recover = false });
        defer ast.deinit(allocator);

        assert(ast.errors.len == 0);

        const text: Text = try .init(allocator, canonical.text);
        defer text.deinit(allocator);

        const syntax: Syntax = try .init(allocator, &ast, &text);
        defer syntax.deinit(allocator);

        const layout: Layout = try .init(allocator, &syntax);
        defer layout.deinit(allocator);

        const capacity = canonical.text.len + text.lines_count() + 1;

        var writer: std.Io.Writer.Allocating = try .initCapacity(allocator, capacity);
        defer writer.deinit();

        var result: Fixed = .{
            .text = undefined,
            .repairs = @splat(0),
            .formatted = canonical.formatted,
        };

        result.repairs[@backingInt(Rule.list_filled)] = canonical.lists;

        relaid_write(&writer.writer, &syntax, &layout, &result.repairs) catch {
            return error.OutOfMemory;
        };

        result.text = try writer.toOwnedSliceSentinel(0);

        if (result.text.len > 0) assert(result.text[result.text.len - 1] == '\n');

        return result;
    }

    pub fn deinit(result: *const Fixed, allocator: std.mem.Allocator) void {
        assert(result.text.len <= source_bytes_max * 2);
        assert(result.repairs.len == rules_count);

        allocator.free(result.text);
    }
};

const Canonical = struct {
    text: [:0]u8,
    lists: u32,
    formatted: bool,

    fn init(allocator: std.mem.Allocator, source: [:0]const u8) FixError!Canonical {
        assert(source.len <= source_bytes_max);
        assert(source_bytes_max > 0);

        var ast = try Ast.parse(allocator, source, .{ .mode = .zig, .recover = false });
        defer ast.deinit(allocator);

        if (ast.errors.len > 0) return error.SyntaxInvalid;

        const broken: Broken = try .init(allocator, &ast);
        defer broken.deinit(allocator);

        const plain = try ast.renderAlloc(allocator);
        defer allocator.free(plain);

        const formatted = !std.mem.eql(u8, plain, source);

        if (broken.lists == 0) {
            return .{
                .text = try allocator.dupeSentinel(u8, plain, 0),
                .lists = 0,
                .formatted = formatted,
            };
        }

        var reparsed = try Ast.parse(allocator, broken.text, .{ .mode = .zig, .recover = false });
        defer reparsed.deinit(allocator);

        assert(reparsed.errors.len == 0);

        const text = try reparsed.renderAlloc(allocator);
        defer allocator.free(text);

        return .{
            .text = try allocator.dupeSentinel(u8, text, 0),
            .lists = broken.lists,
            .formatted = formatted,
        };
    }

    fn deinit(canonical: *const Canonical, allocator: std.mem.Allocator) void {
        assert(canonical.text.len <= source_bytes_max * 2);
        assert(canonical.lists <= canonical.text.len);

        allocator.free(canonical.text);
    }
};

const Broken = struct {
    text: [:0]u8,
    lists: u32,

    fn init(allocator: std.mem.Allocator, ast: *const Ast) error{OutOfMemory}!Broken {
        assert(ast.errors.len == 0);
        assert(ast.source.len <= source_bytes_max);

        const breaks = try allocator.alloc(bool, ast.tokens.len);
        defer allocator.free(breaks);

        @memset(breaks, false);

        var lists: u32 = 0;

        for (0..ast.nodes.len) |index| {
            lists += rows_break(ast, @fromBackingInt(@as(u32, @intCast(index))), breaks);
        }

        const added = std.mem.countScalar(bool, breaks, true);
        const text = try allocator.allocSentinel(u8, ast.source.len + added, 0);

        var length: usize = 0;
        var offset: usize = 0;

        for (ast.tokens.items(.start), breaks) |start, broken| {
            if (!broken) continue;

            @memcpy(text[length..][0 .. start - offset], ast.source[offset..start]);
            length += start - offset;
            text[length] = '\n';
            length += 1;
            offset = start;
        }

        @memcpy(text[length..], ast.source[offset..]);

        assert(length + ast.source.len - offset == text.len);
        assert(lists <= added);

        return .{ .text = text, .lists = lists };
    }

    fn rows_break(ast: *const Ast, node: Node.Index, breaks: []bool) u32 {
        assert(@backingInt(node) < ast.nodes.len);
        assert(breaks.len == ast.tokens.len);

        var buffer: [2]Node.Index = undefined;
        var broken: u32 = 0;

        const elements = rows_of(ast, &buffer, node);

        if (elements.len < 2) return 0;

        for (elements[0 .. elements.len - 1], elements[1..]) |element, next| {
            const token = ast.firstToken(next);

            if (!ast.tokensOnSameLine(ast.lastToken(element), token)) continue;

            breaks[token] = true;
            broken = 1;
        }

        return broken;
    }

    fn deinit(broken: *const Broken, allocator: std.mem.Allocator) void {
        assert(broken.text.len >= broken.lists);
        assert(broken.text.len <= source_bytes_max * 2);

        allocator.free(broken.text);
    }
};

const completion_name = "flush";
const declarations_run_max: u32 = 64;
const wrappers_max: u32 = 16;

comptime {
    assert(rules_count <= @bitSizeOf(Fired));
    assert(source_bytes_max >= file_bytes_max);
}

fn layout_check(allocator: std.mem.Allocator, source: *const Source) !u32 {
    assert(source.path.len > 0);
    assert(source.text.len <= file_bytes_max);

    if (!std.mem.endsWith(u8, source.path, ".zig")) return 0;

    var findings = Findings.init(allocator, source.text) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        error.SyntaxInvalid, error.SourceTooLong => {
            return problem(&.{ .path = source.path, .number = 0 }, "the file does not parse");
        },
    };

    defer findings.deinit(allocator);

    var problems: u32 = 0;

    for (0..findings.bound()) |_| {
        const finding = findings.next() orelse break;
        const location: Line = .{ .path = source.path, .number = finding.line };

        problems += problem(&location, finding.rule.message());
    }

    assert(problems <= findings.bound());

    return problems;
}

fn relaid_write(
    writer: *std.Io.Writer,
    syntax: *const Syntax,
    layout: *const Layout,
    repairs: *[rules_count]u32,
) std.Io.Writer.Error!void {
    assert(layout.marks.len == syntax.text.lines_count() + 1);
    assert(repairs.len == rules_count);

    const text = syntax.text;

    var pending: u32 = 0;
    var opened = false;

    for (0..text.lines_count()) |index| {
        const line: u32 = @intCast(index);

        if (text.blank(line)) {
            pending += 1;

            continue;
        }

        const mark: Mark = if (opened) .closed(.block_blank) else layout.marks[line];
        const kept: u32 = @min(pending, 1);

        const wanted: u32 = switch (mark.verdict) {
            .free => kept,
            .open => 1,
            .closed => 0,
        };

        if (wanted != kept) repairs[@backingInt(mark.rule)] += 1;
        if (wanted == 1) try writer.writeByte('\n');

        try writer.writeAll(text.line(line));
        try writer.writeByte('\n');

        pending = 0;
        opened = syntax.line_tails[line] == .l_brace;
    }
}

fn line_fired(syntax: *const Syntax, layout: *const Layout, line: u32) Fired {
    assert(line < syntax.text.lines_count());
    assert(layout.marks.len == syntax.text.lines_count() + 1);

    const spotted = layout.spots[line];

    const marked = switch (syntax.text.blank(line)) {
        false => code_fired(syntax, layout, line),
        true => blank_fired(syntax, layout, line),
    };

    const fired = marked | spotted;

    assert(fired & spotted == spotted);

    return fired;
}

fn blank_fired(syntax: *const Syntax, layout: *const Layout, line: u32) Fired {
    assert(syntax.text.blank(line));
    assert(layout.marks.len == syntax.text.lines_count() + 1);

    if (line == 0) return 0;

    const text = syntax.text;

    var fired: Fired = 0;

    if (text.blank(line - 1)) fired |= Rule.blank_run.bit();
    if (syntax.line_tails[line - 1] == .l_brace) fired |= Rule.block_blank.bit();

    if (line + 1 < text.lines_count()) {
        const mark = layout.marks[line + 1];
        const closed = mark.verdict == .closed and !text.blank(line + 1);

        if (closed) fired |= mark.rule.bit();
    }

    assert(@popCount(fired) <= 3);

    return fired;
}

fn code_fired(syntax: *const Syntax, layout: *const Layout, line: u32) Fired {
    assert(!syntax.text.blank(line));
    assert(layout.marks.len == syntax.text.lines_count() + 1);

    const mark = layout.marks[line];
    const blank_above = if (line > 0) syntax.text.blank(line - 1) else false;

    if (blank_above) return 0;
    if (mark.verdict != .open) return 0;
    return mark.rule.bit();
}

fn lists_mark(syntax: *const Syntax, layout: *const Layout) void {
    assert(layout.marks.len == syntax.text.lines_count() + 1);
    assert(syntax.ast.errors.len == 0);

    const ast = syntax.ast;

    for (0..ast.nodes.len) |index| {
        const node: Node.Index = @fromBackingInt(@as(u32, @intCast(index)));

        var buffer: [2]Node.Index = undefined;

        if (ast.blockStatements(&buffer, node)) |statements| {
            list_mark(syntax, layout, &.{ .nodes = statements, .scope = .block });
        } else if (ast.fullContainerDecl(&buffer, node)) |container| {
            const scope: Scope = if (ast.nodeTag(node) == .root) .module else .type;

            list_mark(syntax, layout, &.{ .nodes = container.ast.members, .scope = scope });
        } else {
            rows_spot(syntax, layout, node);
        }
    }
}

fn list_mark(syntax: *const Syntax, layout: *const Layout, list: *const List) void {
    assert(layout.marks.len == syntax.text.lines_count() + 1);
    assert(@backingInt(list.scope) <= @backingInt(Scope.type));

    if (list.nodes.len == 0) return;

    var above = statement_of(syntax, list.nodes[0]);
    var lone = true;
    var banded = list.scope == .module;

    if (list.scope == .block) compound_spot(syntax, layout, &above);

    for (list.nodes[1..], 1..) |node, index| {
        const below = statement_of(syntax, node);

        if (list.scope == .block) compound_spot(syntax, layout, &below);
        if (banded) banded = import_of(syntax.ast, &above);

        if (below.line_first > above.line_last) {
            lone = pair_mark(syntax, layout, list.scope, &.{
                .above = &above,
                .below = &below,
                .before = list.nodes[0..index],
                .lone = lone,
                .banded = banded,
            });
        } else {
            lone = false;

            if (list.scope == .block) layout.spots[below.line_first] |= Rule.statements_line.bit();
        }

        above = below;
    }
}

fn pair_mark(syntax: *const Syntax, layout: *const Layout, scope: Scope, pair: *const Pair) bool {
    assert(pair.below.line_first > pair.above.line_last);
    assert(pair.below.line_first < layout.marks.len);

    const top = pair_top(syntax.text, pair);

    var mark = switch (scope) {
        .block => block_mark(syntax, pair),
        .module, .type => container_mark(syntax.ast, pair),
    };

    if (mark.verdict == .closed) {
        if (top != pair.below.line_first) mark = .free;
    }

    layout.marks[top] = mark;

    return switch (mark.verdict) {
        .free => top > pair.above.line_last + 1,
        .open => true,
        .closed => false,
    };
}

fn pair_top(text: *const Text, pair: *const Pair) u32 {
    assert(pair.below.line_first > pair.above.line_last);
    assert(pair.below.line_first < text.lines_count());

    for (pair.above.line_last + 1..pair.below.line_first) |index| {
        const line: u32 = @intCast(index);

        if (!text.blank(line)) {
            assert(line > pair.above.line_last);

            return line;
        }
    }

    return pair.below.line_first;
}

fn block_mark(syntax: *const Syntax, pair: *const Pair) Mark {
    assert(pair.below.line_first > pair.above.line_last);
    assert(pair.before.len > 0);

    const above = pair.above;
    const below = pair.below;

    if (above.kind == .cleanup) {
        if (below.kind == .cleanup) return .free;
        return .open(.cleanup_break);
    }

    if (below.kind == .cleanup) return cleanup_mark(syntax, pair);
    if (above.spans()) return if (completes(syntax.ast, pair)) .free else .open(.fence);
    if (below.spans()) return .open(.fence);
    if (above.kind.declares()) return declaration_mark(syntax, pair);
    if (below.kind.leaves()) return return_mark(syntax, pair);
    if (!above.kind.calls()) return .free;
    if (below.kind.controls()) return .open(.call_break);

    return .free;
}

fn completes(ast: *const Ast, pair: *const Pair) bool {
    assert(pair.above.spans());
    assert(pair.below.kind != .cleanup);

    if (pair.below.spans()) return false;
    if (pair.above.kind != .call) return false;
    if (pair.below.kind != .call) return false;

    var buffer: [1]Node.Index = undefined;

    const call = ast.fullCall(&buffer, unwrapped(ast, pair.below.node)) orelse return false;
    const callee = call.ast.fn_expr;

    const name = switch (ast.nodeTag(callee)) {
        .field_access => ast.tokenSlice(ast.nodeData(callee).node_and_token[1]),
        .identifier => ast.tokenSlice(ast.nodeMainToken(callee)),
        else => return false,
    };

    return std.mem.eql(u8, name, completion_name);
}

fn cleanup_mark(syntax: *const Syntax, pair: *const Pair) Mark {
    assert(pair.below.kind == .cleanup);
    assert(pair.above.kind != .cleanup);

    if (pair.above.spans()) return .open(.fence);
    if (!pair.above.kind.declares()) return .free;

    const name = declared_name(syntax.ast, pair.above.node);

    if (statement_reads(syntax, name, pair.below)) return .closed(.cleanup_weld);
    return .free;
}

fn declaration_mark(syntax: *const Syntax, pair: *const Pair) Mark {
    assert(pair.above.kind.declares());
    assert(!pair.above.public);
    assert(!pair.below.public);
    assert(!pair.above.spans());
    assert(!pair.below.spans());

    switch (pair.below.kind) {
        .constant, .variable => return declarations_mark(pair),
        .branch => return if (run_reads(syntax, pair)) .free else .open(.declaration_break),
        .loop, .choice => return .open(.declaration_break),
        .exit_return, .exit_break => return return_mark(syntax, pair),
        .assertion, .call => {},
        else => return .free,
    }

    if (!pair.lone) return .open(.declaration_break);

    const name = declared_name(syntax.ast, pair.above.node);

    if (statement_reads(syntax, name, pair.below)) return .free;
    return .open(.declaration_break);
}

fn declarations_mark(pair: *const Pair) Mark {
    assert(pair.above.kind.declares());
    assert(pair.below.kind.declares());

    if (pair.above.kind != pair.below.kind) return .open(.declaration_keywords);
    if (pair.above.public != pair.below.public) return .open(.declaration_keywords);

    return .closed(.declaration_weld);
}

fn return_mark(syntax: *const Syntax, pair: *const Pair) Mark {
    assert(pair.below.kind.leaves());
    assert(!pair.above.spans());
    assert(!pair.below.spans());

    const guarded = guards(syntax.ast, pair.above);

    if (pair.lone) {
        if (guarded) return .closed(.return_weld);
        if (feeds(syntax, pair)) return .closed(.return_weld);
    }

    if (pair.below.kind == .exit_break) return .free;
    if (guarded) return .free;
    if (pair.above.kind == .assertion) return .open(.return_break);
    if (pair.lone) return .free;

    return .open(.return_break);
}

fn guards(ast: *const Ast, statement: *const Statement) bool {
    assert(!statement.spans());
    assert(ast.errors.len == 0);

    if (statement.kind != .branch) return false;
    if (!statement.body.exits()) return false;

    const branch = ast.fullIf(unwrapped(ast, statement.node)) orelse return false;
    return branch.ast.else_expr.unwrap() == null;
}

fn feeds(syntax: *const Syntax, pair: *const Pair) bool {
    assert(pair.below.kind.leaves());
    assert(!pair.above.spans());

    const ast = syntax.ast;
    const tags = ast.tokens.items(.tag);
    const node = unwrapped(ast, pair.above.node);

    const last = switch (pair.above.kind) {
        .constant, .variable => ast.fullVarDecl(node).?.ast.mut_token + 1,
        .assignment => ast.nodeMainToken(node) - 1,
        else => return false,
    };

    assert(last >= pair.above.token_first);

    for (pair.above.token_first..last + 1) |index| {
        if (!named(tags, @intCast(index))) continue;
        if (statement_reads(syntax, ast.tokenSlice(@intCast(index)), pair.below)) return true;
    }

    return false;
}

fn named(tags: []const Token.Tag, index: u32) bool {
    assert(index < tags.len);
    assert(tags.len > 0);

    if (tags[index] != .identifier) return false;
    if (index == 0) return true;
    if (tags[index - 1] == .period) return false;
    if (tags[index - 1] != .colon) return true;
    if (index == 1) return true;

    return switch (tags[index - 2]) {
        .keyword_break, .keyword_continue => false,
        else => true,
    };
}

fn container_mark(ast: *const Ast, pair: *const Pair) Mark {
    assert(pair.below.line_first > pair.above.line_last);
    assert(pair.before.len > 0);

    const above = pair.above;
    const below = pair.below;

    if (above.kind == .field) {
        if (below.kind == .field) {
            if (above.documented) return .free;
            if (below.documented) return .free;

            return .closed(.field_weld);
        }
    }

    if (above.spans()) {
        if (above.kind != .field) return .open(.fence);
    }

    if (below.spans()) {
        if (below.kind != .field) return .open(.fence);
    }

    if (!above.kind.declares()) return .free;
    if (!below.kind.declares()) return .free;

    if (pair.banded) {
        if (!import_of(ast, below)) return .open(.band_break);
    }

    return declarations_mark(pair);
}

fn import_of(ast: *const Ast, statement: *const Statement) bool {
    assert(statement.line_first <= statement.line_last);
    assert(ast.errors.len == 0);

    if (statement.kind != .constant) return false;
    if (statement.spans()) return false;

    const declaration = ast.fullVarDecl(statement.node) orelse return false;

    var value = declaration.ast.init_node.unwrap() orelse return false;

    for (0..wrappers_max) |_| {
        if (ast.nodeTag(value) != .field_access) break;

        value = ast.nodeData(value).node_and_token[0];
    }

    return switch (ast.nodeTag(value)) {
        .builtin_call_two,
        .builtin_call_two_comma,
        .builtin_call,
        .builtin_call_comma,
        => std.mem.eql(u8, ast.tokenSlice(ast.nodeMainToken(value)), "@import"),
        else => false,
    };
}

fn run_reads(syntax: *const Syntax, pair: *const Pair) bool {
    assert(pair.before.len > 0);
    assert(pair.above.kind.declares());

    const bound = @min(pair.before.len, declarations_run_max);

    for (0..bound) |offset| {
        const node = pair.before[pair.before.len - 1 - offset];
        const statement = statement_of(syntax, node);

        if (statement.kind != pair.above.kind) return false;
        if (statement.spans()) return false;
        if (statement_reads(syntax, declared_name(syntax.ast, node), pair.below)) return true;
    }

    return false;
}

fn declared_name(ast: *const Ast, node: Node.Index) []const u8 {
    assert(ast.fullVarDecl(node) != null);
    assert(ast.errors.len == 0);

    const declaration = ast.fullVarDecl(node).?;
    const name = ast.tokenSlice(declaration.ast.mut_token + 1);

    assert(name.len > 0);

    return name;
}

fn statement_reads(syntax: *const Syntax, name: []const u8, statement: *const Statement) bool {
    assert(name.len > 0);
    assert(statement.token_first <= statement.token_last);

    const ast = syntax.ast;
    const tags = ast.tokens.items(.tag);

    for (statement.token_first..statement.token_last + 1) |index| {
        if (!named(tags, @intCast(index))) continue;
        if (std.mem.eql(u8, ast.tokenSlice(@intCast(index)), name)) return true;
    }

    return false;
}

fn statement_of(syntax: *const Syntax, node: Node.Index) Statement {
    assert(syntax.token_lines.len == syntax.ast.tokens.len);
    assert(@backingInt(node) < syntax.ast.nodes.len);

    const ast = syntax.ast;
    const tags = ast.tokens.items(.tag);

    var token_first = ast.firstToken(node);
    var token_last = ast.lastToken(node);

    for (0..token_first) |_| {
        if (tags[token_first - 1] != .doc_comment) break;

        token_first -= 1;
    }

    switch (tags[token_last + 1]) {
        .semicolon, .comma => token_last += 1,
        else => {},
    }

    const result: Statement = .{
        .node = node,
        .kind = kind_of(ast, node),
        .body = body_kind(ast, node),
        .documented = token_first != ast.firstToken(node),
        .public = public_of(ast, node),
        .token_first = token_first,
        .token_last = token_last,
        .line_first = syntax.token_lines[token_first],
        .line_last = syntax.token_lines[token_last],
    };

    assert(result.line_first <= result.line_last);

    if (result.public) assert(result.kind.declares());

    return result;
}

fn body_kind(ast: *const Ast, node: Node.Index) Kind {
    assert(@backingInt(node) < ast.nodes.len);
    assert(ast.errors.len == 0);

    if (ast.fullIf(node)) |branch| return kind_of(ast, branch.ast.then_expr);
    if (ast.fullFor(node)) |loop| return kind_of(ast, loop.ast.then_expr);
    if (ast.fullWhile(node)) |loop| return kind_of(ast, loop.ast.then_expr);

    return .other;
}

fn kind_of(ast: *const Ast, start: Node.Index) Kind {
    assert(@backingInt(start) < ast.nodes.len);
    assert(ast.errors.len == 0);

    const node = unwrapped(ast, start);

    return switch (ast.nodeTag(node)) {
        .global_var_decl,
        .local_var_decl,
        .simple_var_decl,
        .aligned_var_decl,
        => declared_kind(ast, node),
        .assign => assigned_kind(ast, node),
        .assign_mul, .assign_div, .assign_mod, .assign_add, .assign_sub => .assignment,
        .assign_shl, .assign_shl_sat, .assign_shr => .assignment,
        .assign_bit_and, .assign_bit_xor, .assign_bit_or => .assignment,
        .assign_mul_wrap, .assign_add_wrap, .assign_sub_wrap => .assignment,
        .assign_mul_sat, .assign_add_sat, .assign_sub_sat, .assign_destructure => .assignment,
        .call, .call_comma, .call_one, .call_one_comma => called_kind(ast, node),
        .builtin_call, .builtin_call_comma, .builtin_call_two, .builtin_call_two_comma => .call,
        .if_simple, .@"if" => .branch,
        .for_simple, .@"for", .while_simple, .while_cont, .@"while" => .loop,
        .@"switch", .switch_comma => .choice,
        .block, .block_semicolon, .block_two, .block_two_semicolon => .block,
        .@"defer", .@"errdefer" => .cleanup,
        .@"return" => .exit_return,
        .@"break" => .exit_break,
        .@"continue" => .exit_continue,
        .container_field, .container_field_init, .container_field_align => .field,
        else => .other,
    };
}

fn unwrapped(ast: *const Ast, start: Node.Index) Node.Index {
    assert(@backingInt(start) < ast.nodes.len);
    assert(wrappers_max > 0);

    var node = start;

    for (0..wrappers_max) |_| {
        node = switch (ast.nodeTag(node)) {
            .@"try", .@"comptime", .@"nosuspend" => ast.nodeData(node).node,
            .@"catch", .@"orelse" => ast.nodeData(node).node_and_node[0],
            .grouped_expression => ast.nodeData(node).node_and_token[0],
            else => break,
        };
    }

    assert(@backingInt(node) < ast.nodes.len);

    return node;
}

fn declared_kind(ast: *const Ast, node: Node.Index) Kind {
    assert(ast.fullVarDecl(node) != null);
    assert(ast.errors.len == 0);

    const keyword = ast.fullVarDecl(node).?.ast.mut_token;

    return switch (ast.tokenTag(keyword)) {
        .keyword_var => .variable,
        else => .constant,
    };
}

fn assigned_kind(ast: *const Ast, node: Node.Index) Kind {
    assert(ast.nodeTag(node) == .assign);
    assert(ast.errors.len == 0);

    const target, const value = ast.nodeData(node).node_and_node;

    if (ast.nodeTag(target) != .identifier) return .assignment;
    if (!std.mem.eql(u8, ast.tokenSlice(ast.nodeMainToken(target)), "_")) return .assignment;

    return switch (ast.nodeTag(unwrapped(ast, value))) {
        .call, .call_comma, .call_one, .call_one_comma => .call,
        .builtin_call, .builtin_call_comma, .builtin_call_two, .builtin_call_two_comma => .call,
        else => .discard,
    };
}

fn called_kind(ast: *const Ast, node: Node.Index) Kind {
    assert(@backingInt(node) < ast.nodes.len);
    assert(ast.errors.len == 0);

    var buffer: [1]Node.Index = undefined;

    const call = ast.fullCall(&buffer, node).?;

    if (ast.nodeTag(call.ast.fn_expr) != .identifier) return .call;

    const name = ast.tokenSlice(ast.nodeMainToken(call.ast.fn_expr));
    return if (std.mem.eql(u8, name, "assert")) .assertion else .call;
}

fn public_of(ast: *const Ast, node: Node.Index) bool {
    assert(@backingInt(node) < ast.nodes.len);
    assert(ast.errors.len == 0);

    const declaration = ast.fullVarDecl(node) orelse return false;

    if (declaration.visib_token) |token| assert(ast.tokenTag(token) == .keyword_pub);

    return declaration.visib_token != null;
}

fn compound_spot(syntax: *const Syntax, layout: *const Layout, statement: *const Statement) void {
    assert(statement.line_first <= statement.line_last);
    assert(statement.line_last < layout.spots.len);

    if (statement.spans()) return;
    if (!statement.kind.controls()) return;

    var nested = statement.body.controls();

    if (syntax.ast.fullIf(statement.node)) |branch| {
        if (branch.ast.else_expr.unwrap()) |other| {
            if (kind_of(syntax.ast, other).controls()) nested = true;
        }
    }

    if (nested) layout.spots[statement.line_first] |= Rule.statement_compound.bit();
}

fn rows_spot(syntax: *const Syntax, layout: *const Layout, node: Node.Index) void {
    assert(@backingInt(node) < syntax.ast.nodes.len);
    assert(syntax.token_lines.len == syntax.ast.tokens.len);

    const ast = syntax.ast;

    var buffer: [2]Node.Index = undefined;

    const elements = rows_of(ast, &buffer, node);

    if (elements.len < 2) return;

    for (elements[0 .. elements.len - 1], elements[1..]) |element, next| {
        const token = ast.firstToken(next);

        if (!ast.tokensOnSameLine(ast.lastToken(element), token)) continue;

        layout.spots[syntax.token_lines[token]] |= Rule.list_filled.bit();

        return;
    }
}

fn rows_of(ast: *const Ast, buffer: *[2]Node.Index, node: Node.Index) []const Node.Index {
    assert(@backingInt(node) < ast.nodes.len);
    assert(ast.errors.len == 0);

    const list = ast.fullArrayInit(buffer, node) orelse return &.{};
    const elements = list.ast.elements;

    if (elements.len == 0) return &.{};
    if (ast.tokensOnSameLine(list.ast.lbrace, ast.firstToken(elements[0]))) return &.{};

    assert(ast.firstToken(elements[0]) > list.ast.lbrace);

    return elements;
}

const Case = struct {
    source: [:0]const u8,
    findings: []const Finding,
};

const case_findings_max: u32 = 64;

fn findings_of(source: [:0]const u8, buffer: *[case_findings_max]Finding) ![]const Finding {
    assert(source.len <= source_bytes_max);
    assert(case_findings_max > 0);

    var findings: Findings = try .init(testing.allocator, source);
    defer findings.deinit(testing.allocator);

    var count: u32 = 0;

    for (0..findings.bound()) |_| {
        const finding = findings.next() orelse break;

        if (count == case_findings_max) return error.FindingsTooMany;

        buffer[count] = finding;
        count += 1;
    }

    return buffer[0..count];
}

fn case_check(case: *const Case) !void {
    assert(case.source.len > 0);
    assert(case.findings.len <= case_findings_max);

    var buffer: [case_findings_max]Finding = undefined;

    try testing.expectEqualSlices(Finding, case.findings, try findings_of(case.source, &buffer));

    const reference = try reference_fixed(testing.allocator, case);
    defer testing.allocator.free(reference);

    const fixed: Fixed = try .init(testing.allocator, case.source);
    defer fixed.deinit(testing.allocator);

    try testing.expectEqualStrings(reference, fixed.text);
    try testing.expectEqual(@as(usize, 0), (try findings_of(fixed.text, &buffer)).len);

    const again: Fixed = try .init(testing.allocator, fixed.text);
    defer again.deinit(testing.allocator);

    try testing.expectEqualStrings(fixed.text, again.text);
    try testing.expect(!again.formatted);
}

fn reference_fixed(allocator: std.mem.Allocator, case: *const Case) ![]u8 {
    assert(case.source.len > 0);
    assert(case.findings.len <= case_findings_max);

    var output: std.Io.Writer.Allocating = .init(allocator);
    defer output.deinit();

    var lines = std.mem.splitScalar(u8, std.mem.trimEnd(u8, case.source, "\n"), '\n');
    var number: u32 = 0;

    for (0..case.source.len + 1) |_| {
        const line = lines.next() orelse break;

        var edit: Verdict = .free;

        number += 1;

        for (case.findings) |finding| {
            if (finding.line == number) edit = reference_edit(finding.rule);
        }

        if (edit == .closed) continue;
        if (edit == .open) try output.writer.writeByte('\n');

        try output.writer.writeAll(line);
        try output.writer.writeByte('\n');
    }

    return output.toOwnedSlice();
}

fn reference_edit(rule: Rule) Verdict {
    assert(@backingInt(rule) < rules_count);
    assert(rule != .list_filled);

    return switch (rule) {
        .block_blank, .blank_run, .cleanup_weld, .declaration_weld => .closed,
        .field_weld, .return_weld => .closed,
        .fence, .cleanup_break, .declaration_keywords, .band_break => .open,
        .declaration_break, .call_break, .return_break => .open,
        .statements_line, .statement_compound, .list_filled => unreachable,
    };
}

test "a blank line never opens a block and never follows another blank line" {
    try case_check(&.{
        .source =
        \\fn opened() void {
        \\
        \\    work();
        \\
        \\
        \\    rest();
        \\}
        \\
        ,
        .findings = &.{
            .{ .line = 2, .rule = .block_blank },
            .{ .line = 5, .rule = .blank_run },
        },
    });
}

test "a comment under a block header keeps no blank line above it" {
    try case_check(&.{
        .source =
        \\const Table = struct {
        \\
        \\    // The first field.
        \\    first: u32,
        \\};
        \\
        \\fn opened(table: Table) void {
        \\
        \\    // The first statement.
        \\    switch (table.first) {
        \\
        \\        // The first arm.
        \\        0 => work(),
        \\        else => {},
        \\    }
        \\}
        \\
        ,
        .findings = &.{
            .{ .line = 2, .rule = .block_blank },
            .{ .line = 8, .rule = .block_blank },
            .{ .line = 11, .rule = .block_blank },
        },
    });
}

test "a block takes a blank line before it opens and after it closes" {
    try case_check(&.{
        .source =
        \\fn spaced(items: []const u8) u32 {
        \\    var total: u32 = 0;
        \\    for (items) |item| {
        \\        if (item == 0) {
        \\            total += 1;
        \\        }
        \\    }
        \\    total += 1;
        \\
        \\    while (total > 9) {
        \\        total -= 9;
        \\    }
        \\
        \\    return total;
        \\}
        \\
        ,
        .findings = &.{
            .{ .line = 3, .rule = .fence },
            .{ .line = 8, .rule = .fence },
        },
    });
}

test "a statement that spans several lines takes a blank line on each side" {
    try case_check(&.{
        .source =
        \\fn fenced(view: *View) void {
        \\    const count = view.count;
        \\    const first: Rect = .{
        \\        .column = 0,
        \\        .row = 0,
        \\    };
        \\    const row = if (count > 0)
        \\        first.row
        \\    else
        \\        view.row;
        \\    const kind = switch (count) {
        \\        0 => Kind.none,
        \\        else => Kind.some,
        \\    };
        \\    const found = view.find(kind) orelse
        \\        view.first();
        \\    view.draw(.{
        \\        .rect = first,
        \\        .row = row,
        \\        .found = found,
        \\    });
        \\    view.present();
        \\}
        \\
        ,
        .findings = &.{
            .{ .line = 3, .rule = .fence },
            .{ .line = 7, .rule = .fence },
            .{ .line = 11, .rule = .fence },
            .{ .line = 15, .rule = .fence },
            .{ .line = 17, .rule = .fence },
            .{ .line = 22, .rule = .fence },
        },
    });
}

test "no fence is owed at a block's edges, between switch arms, or inside a field list" {
    try case_check(&.{
        .source =
        \\const Shape = struct {
        \\    origin: Point,
        \\    filled: bool,
        \\    extent: struct {
        \\        width: u32,
        \\        height: u32,
        \\    },
        \\    const sides: u32 = 4;
        \\
        \\    fn area(shape: Shape) u32 {
        \\        return switch (shape.filled) {
        \\            true => area: {
        \\                const width = shape.extent.width;
        \\                break :area width * shape.extent.height;
        \\            },
        \\            false => switch (shape.origin.column) {
        \\                0 => 0,
        \\                else => 1,
        \\            },
        \\        };
        \\    }
        \\};
        \\
        ,
        .findings = &.{},
    });
}

test "a flush stays with the write that spans several lines above it" {
    try case_check(&.{
        .source =
        \\fn sent(writer: *Writer, size: Size) !void {
        \\    try writer.print("{d} {d}", .{
        \\        size.width,
        \\        size.height,
        \\    });
        \\    try writer.flush();
        \\
        \\    const total: Size = .{
        \\        .width = size.width,
        \\        .height = size.height,
        \\    };
        \\    try writer.flush();
        \\
        \\    try writer.print("{d}", .{
        \\        total.width,
        \\    });
        \\    try writer.end();
        \\}
        \\
        ,
        .findings = &.{
            .{ .line = 12, .rule = .fence },
            .{ .line = 17, .rule = .fence },
        },
    });
}

test "a declaration that spans several lines is fenced at every scope but a field list" {
    try case_check(&.{
        .source =
        \\const limit: u32 = 8;
        \\const names = [_][]const u8{
        \\    "first",
        \\    "second",
        \\};
        \\const Pair = struct {
        \\    left: u32,
        \\    right: u32,
        \\    const zero: Pair = .{
        \\        .left = 0,
        \\        .right = 0,
        \\    };
        \\    const one: u32 = 1;
        \\};
        \\fn first() []const u8 {
        \\    return names[0];
        \\}
        \\
        ,
        .findings = &.{
            .{ .line = 2, .rule = .fence },
            .{ .line = 6, .rule = .fence },
            .{ .line = 9, .rule = .fence },
            .{ .line = 13, .rule = .fence },
            .{ .line = 15, .rule = .fence },
        },
    });
}

test "a cleanup stays with its acquisition and the break falls below the pair" {
    try case_check(&.{
        .source =
        \\fn loaded(path: []const u8) !u32 {
        \\    const file = try open(path);
        \\
        \\    defer file.close();
        \\    const size = try file.size();
        \\    const buffer = try allocate(.{
        \\        .size = size,
        \\        .alignment = 8,
        \\    });
        \\    errdefer release(buffer);
        \\    defer log.flush();
        \\
        \\    lock.acquire();
        \\    defer lock.release();
        \\
        \\    return size;
        \\}
        \\
        ,
        .findings = &.{
            .{ .line = 3, .rule = .cleanup_weld },
            .{ .line = 5, .rule = .cleanup_break },
            .{ .line = 6, .rule = .fence },
            .{ .line = 10, .rule = .fence },
        },
    });
}

test "declarations of one keyword stay welded and the two keywords stay apart" {
    try case_check(&.{
        .source =
        \\fn summed(items: []const u32) u32 {
        \\    const first = items[0];
        \\
        \\    const last = items[items.len - 1];
        \\    var total: u32 = first;
        \\    var count: u32 = 1;
        \\    const limit = last;
        \\
        \\    total += limit;
        \\    count += 1;
        \\
        \\    return total / count;
        \\}
        \\
        ,
        .findings = &.{
            .{ .line = 3, .rule = .declaration_weld },
            .{ .line = 5, .rule = .declaration_keywords },
            .{ .line = 7, .rule = .declaration_keywords },
        },
    });
}

test "a module holds its imports in one band and its constants in the next, each packed" {
    try case_check(&.{
        .source =
        \\const std = @import("std");
        \\
        \\const geometry = @import("geometry.zig");
        \\const Rect = @import("geometry.zig").Rect;
        \\const module = @This();
        \\const assert = std.debug.assert;
        \\
        \\const Point = geometry.Point;
        \\const style = @import("style.zig");
        \\const Style = style.Style;
        \\
        \\var instance: u32 = 0;
        \\
        \\var count: u32 = 0;
        \\const limit: u32 = 8;
        \\const Shape = struct {
        \\    sides: u32,
        \\};
        \\const corners: u32 = 4;
        \\
        \\pub const edges: u32 = 4;
        \\fn first() u32 {
        \\    return limit;
        \\}
        \\
        ,
        .findings = &.{
            .{ .line = 2, .rule = .declaration_weld },
            .{ .line = 5, .rule = .band_break },
            .{ .line = 7, .rule = .declaration_weld },
            .{ .line = 13, .rule = .declaration_weld },
            .{ .line = 15, .rule = .declaration_keywords },
            .{ .line = 16, .rule = .fence },
            .{ .line = 19, .rule = .fence },
            .{ .line = 22, .rule = .fence },
        },
    });
}

test "a type body packs its fields and its declarations of one keyword and visibility" {
    try case_check(&.{
        .source =
        \\const Shape = struct {
        \\    origin: Point,
        \\
        \\    extent: struct {
        \\        width: u32,
        \\
        \\        height: u32,
        \\    },
        \\
        \\    filled: bool,
        \\
        \\    const sides: u32 = 4;
        \\
        \\    pub const corners: u32 = 4;
        \\    var drawn: u32 = 0;
        \\
        \\    var counted: u32 = 0;
        \\};
        \\
        \\const Kind = enum {
        \\    none,
        \\
        \\    some,
        \\};
        \\
        \\const Native = struct {
        \\    const linux = @import("linux.zig");
        \\    const limit: u32 = 8;
        \\};
        \\
        ,
        .findings = &.{
            .{ .line = 3, .rule = .field_weld },
            .{ .line = 6, .rule = .field_weld },
            .{ .line = 9, .rule = .field_weld },
            .{ .line = 15, .rule = .declaration_keywords },
            .{ .line = 16, .rule = .declaration_weld },
            .{ .line = 22, .rule = .field_weld },
        },
    });
}

test "a change of keyword or visibility starts a new run of declarations at every scope" {
    try case_check(&.{
        .source =
        \\const std = @import("std");
        \\pub const json = @import("json.zig");
        \\
        \\const limit: u32 = 8;
        \\pub const width: u32 = 4;
        \\
        \\pub const height: u32 = 2;
        \\var count: u32 = 0;
        \\pub var total: u32 = 0;
        \\
        \\const Box = struct {
        \\    const sides: u32 = 4;
        \\    pub const corners: u32 = 4;
        \\
        \\    pub const edges: u32 = 12;
        \\};
        \\
        ,
        .findings = &.{
            .{ .line = 2, .rule = .declaration_keywords },
            .{ .line = 5, .rule = .declaration_keywords },
            .{ .line = 6, .rule = .declaration_weld },
            .{ .line = 8, .rule = .declaration_keywords },
            .{ .line = 9, .rule = .declaration_keywords },
            .{ .line = 13, .rule = .declaration_keywords },
            .{ .line = 14, .rule = .declaration_weld },
        },
    });
}

test "a documented declaration is its own paragraph and a documented field keeps its gaps" {
    try case_check(&.{
        .source =
        \\const first: u32 = 1;
        \\/// The second.
        \\const second: u32 = 2;
        \\const third: u32 = 3;
        \\
        \\const Pair = struct {
        \\    left: u32,
        \\
        \\    /// The right side.
        \\    right: u32,
        \\
        \\    extra: u32,
        \\    /// The last.
        \\    last: u32,
        \\};
        \\
        ,
        .findings = &.{
            .{ .line = 2, .rule = .fence },
            .{ .line = 4, .rule = .fence },
        },
    });
}

test "a declaration group breaks before a call or control flow, but for a guard that validates it" {
    try case_check(&.{
        .source =
        \\fn parsed(text: []const u8, reader: *Reader) ?u32 {
        \\    const hex = starts_with(text, "0x");
        \\    const digits = if (hex) text[2..] else text;
        \\    const base: u8 = if (hex) 16 else 10;
        \\    if (digits.len == 0) return null;
        \\
        \\    const serial = reader.next();
        \\    if (base == 10) return null;
        \\
        \\    const length = reader.next();
        \\    reader.skip(base);
        \\
        \\    const value = parse(digits, base);
        \\    for (digits) |digit| check(digit);
        \\
        \\    const twice = (serial + length + value) * 2;
        \\    _ = reader.next();
        \\
        \\    return twice;
        \\}
        \\
        ,
        .findings = &.{
            .{ .line = 8, .rule = .declaration_break },
            .{ .line = 11, .rule = .declaration_break },
            .{ .line = 14, .rule = .declaration_break },
            .{ .line = 17, .rule = .declaration_break },
        },
    });
}

test "a lone declaration may stay with the single line that consumes it" {
    try case_check(&.{
        .source =
        \\fn grouped(view: *View) void {
        \\    const width = view.width;
        \\    const height = view.height;
        \\    view.resize(width, height);
        \\
        \\    var shown = view.state;
        \\    shown.width = width;
        \\
        \\    var path: Path = .empty;
        \\    path.move_to(width, height);
        \\
        \\    const total = width + height;
        \\    view.report(total);
        \\
        \\    view.draw(&path, shown);
        \\}
        \\
        ,
        .findings = &.{.{ .line = 4, .rule = .declaration_break }},
    });
}

test "a return is its own paragraph, but for a guard above it or a single line that stands alone" {
    try case_check(&.{
        .source =
        \\fn chosen(items: []const u32, wanted: u32) ?u32 {
        \\    if (wanted == 0) return null;
        \\    return items[wanted];
        \\}
        \\
        \\fn fed(items: []const u32) u32 {
        \\    assert(items.len > 0);
        \\
        \\    const last = items[items.len - 1];
        \\    return last + 1;
        \\}
        \\
        \\fn built(items: []const u32) u32 {
        \\    const first = items[0];
        \\    const last = items[items.len - 1];
        \\    return first + last;
        \\}
        \\
        \\fn checked(items: []const u32) u32 {
        \\    assert(items.len > 0);
        \\    return items[0];
        \\}
        \\
        \\fn dropped(queue: *Queue) void {
        \\    if (queue.full()) {
        \\        queue.dropped += 1;
        \\        return;
        \\    }
        \\
        \\    queue.count += 1;
        \\    queue.total += 1;
        \\    return;
        \\}
        \\
        ,
        .findings = &.{
            .{ .line = 16, .rule = .return_break },
            .{ .line = 21, .rule = .return_break },
            .{ .line = 32, .rule = .return_break },
        },
    });
}

test "a return joins the lone line that feeds it" {
    try case_check(&.{
        .source =
        \\fn joined(first: u32, second: u32) u32 {
        \\    const total = first + second;
        \\
        \\    return total;
        \\}
        \\
        \\fn paired(first: u32, second: u32) u32 {
        \\    const left = first + 1;
        \\    const right = second + 1;
        \\
        \\    return left + right;
        \\}
        \\
        \\fn unrelated(view: *View, first: u32) Size {
        \\    view.count = first;
        \\
        \\    return .{ .view = first };
        \\}
        \\
        \\fn stored(view: *View, first: u32) u32 {
        \\    view.count = first;
        \\
        \\    return view.count;
        \\}
        \\
        \\fn wrapped(first: u32) Size {
        \\    const width = first * 2;
        \\
        \\    return .{
        \\        .width = width,
        \\        .height = first,
        \\    };
        \\}
        \\
        ,
        .findings = &.{
            .{ .line = 3, .rule = .return_weld },
            .{ .line = 22, .rule = .return_weld },
        },
    });
}

test "a return joins the lone guard above it" {
    try case_check(&.{
        .source =
        \\fn guarded(items: []const u32) ?u32 {
        \\    if (items.len == 0) return null;
        \\
        \\    return items[0];
        \\}
        \\
        \\fn filtered(items: []const u32) ?u32 {
        \\    if (items.len == 0) return null;
        \\    if (items[0] == 0) return null;
        \\
        \\    return items[0];
        \\}
        \\
        \\fn asserted(items: []const u32) u32 {
        \\    assert(items.len > 0);
        \\
        \\    return items[0];
        \\}
        \\
        \\fn either(first: u32) u32 {
        \\    if (first == 0) return 1 else work();
        \\
        \\    return first;
        \\}
        \\
        \\fn validated(text: []const u8) ?u32 {
        \\    const digits = text[2..];
        \\    if (digits.len == 0) return null;
        \\    return parse(digits);
        \\}
        \\
        ,
        .findings = &.{.{ .line = 3, .rule = .return_weld }},
    });
}

test "a break joins its lone guard or feeder as a return does" {
    try case_check(&.{
        .source =
        \\fn chosen(items: []const u32, found: *Found) u32 {
        \\    const last = blk: {
        \\        if (items.len == 0) break :blk 0;
        \\
        \\        const value = items[items.len - 1];
        \\
        \\        break :blk value;
        \\    };
        \\
        \\    const first = blk: {
        \\        if (items.len == 0) break :blk 0;
        \\
        \\        break :blk items[0];
        \\    };
        \\
        \\    const index = found: {
        \\        found.count += 1;
        \\
        \\        break :found 0;
        \\    };
        \\
        \\    for (items) |item| {
        \\        work(item);
        \\
        \\        break;
        \\    }
        \\
        \\    for (items) |item| {
        \\        if (item == 0) break;
        \\
        \\        continue;
        \\    }
        \\
        \\    for (items) |item| {
        \\        work(item);
        \\        rest(item);
        \\        break;
        \\    }
        \\
        \\    return first + last + index;
        \\}
        \\
        ,
        .findings = &.{
            .{ .line = 6, .rule = .return_weld },
            .{ .line = 12, .rule = .return_weld },
        },
    });
}

test "a call breaks before the control flow below it" {
    try case_check(&.{
        .source =
        \\fn applied(view: *View, limit: ?u32) void {
        \\    assert(view.count > 0);
        \\    if (limit) |bound| assert(bound > 0);
        \\
        \\    view.reset();
        \\    for (view.items) |*item| item.reset();
        \\
        \\    view.count = 0;
        \\    if (limit == null) view.limit = 0;
        \\    if (view.limit == 0) view.hide();
        \\}
        \\
        ,
        .findings = &.{
            .{ .line = 3, .rule = .call_break },
            .{ .line = 6, .rule = .call_break },
        },
    });
}

test "a line that stands alone may stay with the single line below it" {
    try case_check(&.{
        .source =
        \\fn is_root(object: Object) bool {
        \\    assert(object.widget <= limit);
        \\
        \\    if (object.widget == 0) assert(object.item == 0);
        \\    return object.widget == 0;
        \\}
        \\
        \\fn chevron_draw(canvas: *const Canvas, points: []const Point) void {
        \\    const left: f32 = @floatFromInt(canvas.column);
        \\    const top: f32 = @floatFromInt(canvas.row);
        \\
        \\    var path: Path = .empty;
        \\    path.move_to(.{ .column = left + points[0].column, .row = top + points[0].row });
        \\
        \\    for (points[1..]) |point| {
        \\        const vertex: Vertex = .{
        \\            .column = left + point.column,
        \\            .row = top + point.row,
        \\        };
        \\
        \\        path.line_to(vertex) catch return;
        \\    }
        \\
        \\    path.close() catch return;
        \\}
        \\
        \\fn push(queue: *Queue, event: Event) void {
        \\    if (queue.count == events_max) {
        \\        queue.dropped +|= 1;
        \\        return;
        \\    }
        \\
        \\    for (queue.items) |*item| {
        \\        const codepoint = item.codepoint;
        \\        item.* = .{ .codepoint = codepoint, .glyph = event.glyph };
        \\    }
        \\}
        \\
        ,
        .findings = &.{},
    });
}

test "one pass repairs each kind of gap a function holds" {
    try case_check(&.{
        .source =
        \\fn is_root(object: Object) bool {
        \\    assert(object.widget <= limit);
        \\    if (object.widget == 0) assert(object.item == 0);
        \\
        \\    return object.widget == 0;
        \\}
        \\
        \\fn chevron_draw(canvas: *const Canvas) void {
        \\    const left: f32 = @floatFromInt(canvas.column);
        \\    const top: f32 = @floatFromInt(canvas.row);
        \\    var path: Path = .empty;
        \\
        \\    path.move_to(.{ .column = left, .row = top });
        \\    canvas.painter.fill(.{
        \\        .path = &path,
        \\        .color = canvas.color,
        \\    });
        \\    canvas.present();
        \\}
        \\
        \\fn width_limit(application: *Application, target: Widget) u32 {
        \\    const entry = application.node(target);
        \\
        \\    const limit = geometry.coordinate_max;
        \\
        \\    return @min(entry.width, limit);
        \\}
        \\
        ,
        .findings = &.{
            .{ .line = 3, .rule = .call_break },
            .{ .line = 11, .rule = .declaration_keywords },
            .{ .line = 14, .rule = .fence },
            .{ .line = 18, .rule = .fence },
            .{ .line = 23, .rule = .declaration_weld },
        },
    });
}

test "a line holds one statement, and a single-line statement one decision" {
    const source =
        \\fn packed_lines(items: []const u32) u32 {
        \\    var total: u32 = 0;
        \\
        \\    total += 1; total += 2;
        \\
        \\    if (total > 2) return total;
        \\
        \\    for (items) |item| total += item;
        \\
        \\    for (items) |item| if (item > 0) work(item);
        \\
        \\    return total;
        \\}
        \\
    ;

    const packed_found = [_]Finding{
        .{ .line = 4, .rule = .statements_line },
        .{ .line = 10, .rule = .statement_compound },
    };

    const split_found = [_]Finding{.{ .line = 11, .rule = .statement_compound }};

    var buffer: [case_findings_max]Finding = undefined;

    try testing.expectEqualSlices(Finding, &packed_found, try findings_of(source, &buffer));

    const fixed: Fixed = try .init(testing.allocator, source);
    defer fixed.deinit(testing.allocator);

    try testing.expect(fixed.formatted);
    try testing.expect(std.mem.find(u8, fixed.text, "    total += 1;\n    total += 2;\n") != null);
    try testing.expectEqualSlices(Finding, &split_found, try findings_of(fixed.text, &buffer));
}

test "a wrapped list holds one element on each line" {
    const source =
        \\const offsets = [_]u8{
        \\    1, 2, 3,
        \\    4, 5, 6,
        \\};
        \\
        \\const names = [_][]const u8{
        \\    "first",
        \\    "second",
        \\};
        \\
        \\const pair = [_]u8{ 1, 2 };
        \\
        \\fn drawn(canvas: *Canvas) void {
        \\    canvas.label(.left, .{
        \\        .text = "name",
        \\        .rows = &.{ 1, 2 },
        \\    });
        \\}
        \\
    ;

    var buffer: [case_findings_max]Finding = undefined;

    const found = try findings_of(source, &buffer);

    try testing.expectEqualSlices(Finding, &.{.{ .line = 2, .rule = .list_filled }}, found);

    const fixed: Fixed = try .init(testing.allocator, source);
    defer fixed.deinit(testing.allocator);

    const exploded = "const offsets = [_]u8{\n    1,\n    2,\n    3,\n    4,\n    5,\n    6,\n};\n";
    const rest = source[std.mem.find(u8, source, "\nconst names").?..];

    try testing.expect(std.mem.startsWith(u8, fixed.text, exploded));
    try testing.expect(std.mem.endsWith(u8, fixed.text, rest));
    try testing.expectEqual(@as(u32, 1), fixed.repairs[@backingInt(Rule.list_filled)]);
    try testing.expectEqual(@as(usize, 0), (try findings_of(fixed.text, &buffer)).len);
}

test "zig fmt leaves no other list filled, so only an array's rows are checked" {
    const filled =
        \\fn called() void {
        \\    draw(
        \\        first, second,
        \\        third,
        \\    );
        \\    const point: Point = .{
        \\        .column = 1, .row = 2,
        \\    };
        \\    switch (point.column) {
        \\        1, 2,
        \\        3, => {},
        \\        else => {},
        \\    }
        \\}
        \\
    ;

    var ast = try Ast.parse(testing.allocator, filled, .{ .mode = .zig, .recover = false });
    defer ast.deinit(testing.allocator);

    const formatted = try ast.renderAlloc(testing.allocator);
    defer testing.allocator.free(formatted);

    const exploded = [_][]const u8{
        "        first,\n        second,\n",
        "        .column = 1,\n        .row = 2,\n",
        "        1,\n        2,\n        3,\n",
    };

    for (exploded) |list| try testing.expect(std.mem.find(u8, formatted, list) != null);
}

test "the fixer hands lexical hygiene to zig fmt" {
    const source = "fn spaced() void {\r\n\tconst first = 1;  \r\n\r\n\r\n" ++
        "\t_ = first;\r\n}\r\n\r\n\r\n";

    const expected = "fn spaced() void {\n    const first = 1;\n\n    _ = first;\n}\n";
    const fixed: Fixed = try .init(testing.allocator, source);
    defer fixed.deinit(testing.allocator);

    try testing.expect(fixed.formatted);
    try testing.expectEqualStrings(expected, fixed.text);

    const unfinished: Fixed = try .init(testing.allocator, "const first = 1;");
    defer unfinished.deinit(testing.allocator);

    try testing.expectEqualStrings("const first = 1;\n", unfinished.text);
    const broken = "fn broken( void {}\n";

    try testing.expectError(error.SyntaxInvalid, Fixed.init(testing.allocator, broken));
    try testing.expectError(error.SyntaxInvalid, Findings.init(testing.allocator, broken));
}

test whitespace_check {
    const location: Line = .{ .path = "src/example.zig", .number = 1, .report = .silent };

    try testing.expectEqual(@as(u32, 0), whitespace_check(&location, "    const first = 1;"));
    try testing.expectEqual(@as(u32, 1), whitespace_check(&location, "\tconst first = 1;"));
    try testing.expectEqual(@as(u32, 1), whitespace_check(&location, "    const first = 1; "));
    try testing.expectEqual(@as(u32, 1), whitespace_check(&location, "    const first = 1;\r"));
    try testing.expectEqual(@as(u32, 3), whitespace_check(&location, "\tconst first = 1;\r "));
}

test shape_check {
    const cases = [_]struct { text: [:0]const u8, problems: u32 }{
        .{ .text = "const first = 1;\n", .problems = 0 },
        .{ .text = "const first = 1;", .problems = 1 },
        .{ .text = "const first = 1;\n\n", .problems = 1 },
        .{ .text = "", .problems = 1 },
    };

    for (cases) |case| {
        const source: Source = .{ .path = "src/example.zig", .text = case.text };

        try testing.expectEqual(case.problems, shape_check(&source, .silent));
    }
}

test path_portable {
    var windows = "src\\apk\\certificate.zig".*;
    var posix = "src/apk/certificate.zig".*;

    path_portable(&windows, '\\');
    path_portable(&posix, '/');

    try testing.expectEqualStrings("src/apk/certificate.zig", &windows);
    try testing.expectEqualStrings("src/apk/certificate.zig", &posix);
    try testing.expect(collected("certificate.zig"));
    try testing.expect(collected("README.md"));
    try testing.expect(!collected("de.po"));
}

const directories_windows = [_][]const u8{ "alpha", "alpha\\inner" };
const directories_windows_faulty = directories_windows ++ [_][]const u8{"alpha\\zeta"};

const sources_windows = [_]Source{
    .{
        .path = "src\\alpha.zig",
        .text = "pub const beta = @import(\"alpha/beta.zig\");\n" ++
            "pub const inner = @import(\"alpha/inner.zig\");\n",
    },
    .{
        .path = "src\\alpha\\beta.zig",
        .text = "const gamma = @import(\"../gamma.zig\");\n\ntest \"beta\" {}\n",
    },
    .{ .path = "src\\alpha\\inner.zig", .text = "pub const value: u32 = 3;\n" },
    .{ .path = "src\\gamma.zig", .text = "pub const value: u32 = 1;\n\ntest \"gamma\" {}\n" },
    .{ .path = "src\\main.zig", .text = "pub const alpha = @import(\"alpha.zig\");\n" },
    .{
        .path = "src\\unit_tests.zig",
        .text = "test {\n" ++
            "    _ = @import(\"alpha/beta.zig\");\n" ++
            "    _ = @import(\"gamma.zig\");\n" ++
            "}\n",
    },
};

const sources_windows_faulty = sources_windows ++ [_]Source{
    .{ .path = "src\\alpha\\orphan.zig", .text = "pub const orphan: u32 = 0;\n" },
    .{ .path = "src\\delta.zig", .text = "pub const value: u32 = 2;\n\ntest \"delta\" {}\n" },
    .{ .path = "src\\epsilon.zig", .text = "pub const beta = @import(\"alpha/beta.zig\");\n" },
    .{
        .path = "src\\fuzz_tests.zig",
        .text = "pub const delta = @import(\"delta.zig\");\n" ++
            "pub const epsilon = @import(\"epsilon.zig\");\n",
    },
};

test "the whole check passes a tree described with Windows separators and finds the faults in one" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();

    const sound = try tree_described(arena.allocator(), &.{
        .sources = &sources_windows,
        .directories = &directories_windows,
        .report = .printed,
    });

    const faulty = try tree_described(arena.allocator(), &.{
        .sources = &sources_windows_faulty,
        .directories = &directories_windows_faulty,
        .report = .silent,
    });

    const faults: Tally = .{
        .files = 0,
        .layouts = 0,
        .imports = 3,
        .directories = 1,
    };

    try testing.expectEqual(std.mem.zeroes(Tally), try tree_check(arena.allocator(), &sound));
    try testing.expectEqual(faults, try tree_check(arena.allocator(), &faulty));
}

const Description = struct {
    sources: []const Source,
    directories: []const []const u8,
    report: Report,
};

fn tree_described(allocator: std.mem.Allocator, description: *const Description) !Tree {
    assert(description.sources.len > 0);
    assert(description.sources.len <= files_max);
    assert(description.directories.len <= directories_max);

    const sources = try allocator.create(Sources);
    const directories = try allocator.create(Directories);

    sources.count = @intCast(description.sources.len);
    directories.count = @intCast(description.directories.len);

    @memcpy(sources.items[0..sources.count], description.sources);
    @memcpy(directories.items[0..directories.count], description.directories);

    return .{
        .sources = sources,
        .directories = directories,
        .separator = '\\',
        .report = description.report,
    };
}

test "the checks call no path function whose answer depends on the host" {
    const text = @embedFile("tidy.zig");

    var calls: u32 = 0;

    for (paths_host) |call| {
        if (std.mem.find(u8, text, call) == null) continue;

        std.debug.print("tidy: src/tidy.zig calls {s}, which answers differently on Windows\n", .{
            call,
        });

        calls += 1;
    }

    try testing.expectEqual(@as(u32, 0), calls);
}

test "the fixer is idempotent, leaves nothing to report, and agrees with zig fmt on every file" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();

    const tree = try tree_read(arena.allocator());
    const sources = tree.sources;

    var prng = std.Random.DefaultPrng.init(testing.random_seed);
    var scratch = std.heap.ArenaAllocator.init(std.heap.page_allocator);
    defer scratch.deinit();

    var checked: u32 = 0;

    for (sources.items[0..sources.count]) |*source| {
        if (!std.mem.endsWith(u8, source.path, ".zig")) continue;

        defer _ = scratch.reset(.retain_capacity);

        fixer_check(scratch.allocator(), source, prng.random()) catch |err| {
            std.debug.print("tidy: {s}: {s}, seed {d}\n", .{
                source.path,
                @errorName(err),
                testing.random_seed,
            });

            return err;
        };

        checked += 1;
    }

    try testing.expect(checked > 0);
}

fn fixer_check(allocator: std.mem.Allocator, source: *const Source, random: std.Random) !void {
    assert(source.path.len > 0);
    assert(source.text.len <= file_bytes_max);

    const disturbed = try disturbed_text(allocator, source.text, random);
    const fixed: Fixed = try .init(allocator, disturbed);
    const again: Fixed = try .init(allocator, fixed.text);

    if (!std.mem.eql(u8, fixed.text, again.text)) return error.FixerNotIdempotent;

    var findings: Findings = try .init(allocator, fixed.text);

    if (findings.next() != null) return error.FixerLeftFindings;

    var ast = try Ast.parse(allocator, fixed.text, .{ .mode = .zig, .recover = false });

    const formatted = try ast.renderAlloc(allocator);

    if (!std.mem.eql(u8, fixed.text, formatted)) return error.FixerFightsFormatter;

    const lists = fixed.repairs[@backingInt(Rule.list_filled)];
    const density: Density = if (lists == 0) .lines else .bytes;
    const kept = try dense_text(allocator, fixed.text, density);
    const original = try dense_text(allocator, source.text, density);

    if (!std.mem.eql(u8, kept, original)) return error.FixerChangedCode;
}

const Density = enum { lines, bytes };

fn disturbed_text(allocator: std.mem.Allocator, text: []const u8, random: std.Random) ![:0]u8 {
    assert(text.len <= file_bytes_max);
    assert(file_bytes_max > 0);

    var output: std.Io.Writer.Allocating = try .initCapacity(allocator, text.len * 2 + 1);
    var lines = std.mem.splitScalar(u8, std.mem.trimEnd(u8, text, "\n"), '\n');

    for (0..text.len + 1) |_| {
        const line = lines.next() orelse break;
        const blank = std.mem.trim(u8, line, " ").len == 0;

        if (blank) {
            if (random.boolean()) continue;
        } else {
            if (random.uintLessThan(u8, 6) == 0) try output.writer.writeByte('\n');
        }

        try output.writer.writeAll(line);
        try output.writer.writeByte('\n');
    }

    return output.toOwnedSliceSentinel(0);
}

fn dense_text(allocator: std.mem.Allocator, text: []const u8, density: Density) ![]u8 {
    assert(text.len <= source_bytes_max);
    assert(@backingInt(density) <= @backingInt(Density.bytes));

    var output: std.Io.Writer.Allocating = try .initCapacity(allocator, text.len + 1);
    var lines = std.mem.splitScalar(u8, text, '\n');

    for (0..text.len + 1) |_| {
        const line = lines.next() orelse break;

        if (std.mem.trim(u8, line, " ").len == 0) continue;

        switch (density) {
            .lines => try output.writer.writeAll(line),
            .bytes => for (line) |byte| {
                if (byte != ' ') try output.writer.writeByte(byte);
            },
        }

        if (density == .lines) try output.writer.writeByte('\n');
    }

    return output.toOwnedSlice();
}
