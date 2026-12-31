const std = @import("std");
const limits = @import("limits.zig");
const problem_module = @import("problem.zig");
const unicode = @import("unicode.zig");

const assert = std.debug.assert;
const Decimal = problem_module.Decimal;
const Problem = problem_module.Problem;

pub const Field = enum {
    comment,
    description,
    label,
    project_name,
    title,
};

const point_dash_em: u21 = 0x2014;
const point_dash_en: u21 = 0x2013;
const point_dot_above: u21 = 0x307;
const point_i_dotted: u21 = 0x130;
const point_kelvin: u21 = 0x212a;
const point_line_separator: u21 = 0x2028;
const point_paragraph_separator: u21 = 0x2029;
const point_quote_curly: u21 = 0x2019;
const fence_indent_max: u32 = 3;
const fence_length_min: u32 = 3;
const heading_depth_max: u32 = 6;
const label_message = "Label uses lowercase letters, digits, and hyphens, starting with a letter.";
const lowered_count_max: u32 = limits.comment_length_max * 2;
const prose_bytes_max: u32 = @max(limits.comment_bytes_max, limits.description_bytes_max);
const search_steps_max: u32 = 64;

comptime {
    assert(prose_bytes_max <= limits.text_bytes_max);
    assert(fence_length_min > 1);
}

pub const fillers = [_][]const u8{
    "additionally",
    "basically",
    "bolster",
    "comprehensive",
    "crucial",
    "delve",
    "elucidate",
    "essentially",
    "furthermore",
    "game changer",
    "garner",
    "great question",
    "groundbreaking",
    "i hope this helps",
    "in conclusion",
    "in summary",
    "innovative",
    "intricate",
    "it is important to note",
    "it is worth noting",
    "it's important to note",
    "it's worth noting",
    "let me know",
    "leverage",
    "literally",
    "meticulous",
    "meticulously",
    "moreover",
    "needless to say",
    "notably",
    "noteworthy",
    "pivotal",
    "please note",
    "remarkable",
    "robust",
    "seamless",
    "seamlessly",
    "streamline",
    "tapestry",
    "testament",
    "transformative",
    "unveil",
    "utilize",
};

comptime {
    assert(fillers.len <= limits.phrase_count_max);
    assert(limits.description_length_max <= limits.comment_length_max);
    assert(limits.title_length_max <= limits.comment_length_max);
}

pub fn comment_check(text: []const u8) ?Problem {
    assert(text.len <= limits.text_bytes_max);
    assert(std.unicode.utf8ValidateSlice(text));

    if (is_blank(text)) return detail(.comment, "is empty.");
    return prose_check(.comment, text, limits.comment_length_max);
}

pub fn description_check(text: []const u8) ?Problem {
    assert(text.len <= limits.text_bytes_max);
    assert(std.unicode.utf8ValidateSlice(text));

    if (text.len == 0) return null;
    return prose_check(.description, text, limits.description_length_max);
}

pub fn label_check(text: []const u8) ?Problem {
    assert(text.len <= limits.text_bytes_max);
    assert(std.unicode.utf8ValidateSlice(text));

    const length = point_count(text);

    if (length == 0) return detail(.label, "is empty.");

    if (length > limits.label_name_length_max) {
        return problem_length(.label, .{ .found = length, .limit = limits.label_name_length_max });
    }

    if (is_label_shaped(text)) return null;
    return Problem.init(.label, &.{label_message});
}

pub fn project_name_check(text: []const u8) ?Problem {
    assert(text.len <= limits.text_bytes_max);
    assert(std.unicode.utf8ValidateSlice(text));

    return line_check(.project_name, text, limits.project_name_length_max);
}

pub fn title_check(text: []const u8) ?Problem {
    assert(text.len <= limits.text_bytes_max);
    assert(std.unicode.utf8ValidateSlice(text));

    if (line_check(.title, text, limits.title_length_max)) |problem| return problem;
    if (filler_check(.title, text)) |problem| return problem;
    if (std.mem.endsWith(u8, text, ".")) return detail(.title, "ends with a period; remove it.");

    return null;
}

pub fn point_count(text: []const u8) u32 {
    assert(text.len <= limits.text_bytes_max);

    var count: u32 = 0;

    for (text) |byte| {
        if (byte & 0xc0 != 0x80) count += 1;
    }

    assert(count <= text.len);

    return count;
}

pub fn is_label_name(text: []const u8) bool {
    assert(text.len <= limits.text_bytes_max);
    assert(std.unicode.utf8ValidateSlice(text));

    return label_check(text) == null;
}

pub fn is_word_point(point: u21) bool {
    assert(unicode.letters.len > 0);
    assert(unicode.numbers.len > 0);

    if (is_in(&unicode.letters, point)) return true;
    return is_in(&unicode.numbers, point);
}

pub fn is_space_point(point: u21) bool {
    assert(unicode.spaces.len > 0);
    assert(point <= 0x10ffff);

    return is_in(&unicode.spaces, point);
}

fn line_check(field: Field, text: []const u8, length_max: u32) ?Problem {
    assert(text.len <= limits.text_bytes_max);
    assert(length_max > 0);
    assert(length_max <= limits.comment_length_max);

    const length = point_count(text);

    if (length == 0) return detail(field, "is empty.");

    if (length > length_max) {
        return problem_length(field, .{ .found = length, .limit = length_max });
    }

    if (std.mem.findScalar(u8, text, '\n') != null) return detail(field, "is one line.");
    if (!is_trimmed(text)) return detail(field, "starts or ends with a space.");

    return style_check(field, text);
}

fn prose_check(field: Field, text: []const u8, length_max: u32) ?Problem {
    assert(text.len <= limits.text_bytes_max);
    assert(length_max > 0);
    assert(length_max <= limits.comment_length_max);

    const length = point_count(text);

    if (length > length_max) {
        return problem_length(field, .{ .found = length, .limit = length_max });
    }

    var buffer: [prose_bytes_max]u8 = undefined;

    const prose = prose_blank(text, &buffer);

    if (has_heading(prose)) return detail(field, "has a heading; write plain sentences.");

    if (std.mem.find(u8, prose, "**") != null) {
        return detail(field, "has bold markers; remove them.");
    }

    if (style_check(field, text)) |problem| return problem;
    return filler_check(field, text);
}

const Fence = struct {
    indent: u32,
    length: u32,
    marker: u8,
};

const Prose = struct {
    fence: ?Fence = null,
    paragraph_start: ?u32 = null,
};

const Run = struct {
    index: u32,
    length: u32,
};

const Line = struct {
    start: u32,
    end: u32,
};

fn prose_blank(text: []const u8, buffer: *[prose_bytes_max]u8) []const u8 {
    assert(text.len <= buffer.len);
    assert(std.unicode.utf8ValidateSlice(text));

    const prose = buffer[0..text.len];

    @memcpy(prose, text);

    var state: Prose = .{};
    var line_start: u32 = 0;

    for (0..text.len + 1) |_| {
        const line_end = line_end_find(text, line_start);

        state = prose_line(prose, &state, .{ .start = line_start, .end = line_end });

        if (line_end == text.len) break;

        line_start = line_end + 1;
    }

    if (state.paragraph_start) |start| spans_blank(prose[start..]);

    assert(std.unicode.utf8ValidateSlice(prose));

    return prose;
}

fn line_end_find(text: []const u8, start: u32) u32 {
    assert(start <= text.len);
    assert(text.len <= prose_bytes_max);

    const end: u32 = @intCast(std.mem.findScalarPos(u8, text, start, '\n') orelse text.len);

    assert(end >= start);

    return end;
}

fn prose_line(prose: []u8, state: *const Prose, bounds: Line) Prose {
    assert(state.fence == null or state.paragraph_start == null);
    assert(bounds.start <= bounds.end);
    assert(bounds.end <= prose.len);

    const line = prose[bounds.start..bounds.end];

    if (state.fence) |fence| {
        const is_closed = is_fence_close(line, fence);

        blank(line);

        if (is_closed) return .{};
        return .{ .fence = fence };
    }

    if (fence_open(line)) |fence| {
        paragraph_finish(prose, state, bounds.start);
        blank(line);

        return .{ .fence = fence };
    }

    if (is_blank_line(line)) {
        paragraph_finish(prose, state, bounds.start);

        return .{};
    }

    return .{ .paragraph_start = state.paragraph_start orelse bounds.start };
}

fn paragraph_finish(prose: []u8, state: *const Prose, end: u32) void {
    assert(end <= prose.len);
    assert(state.fence == null);

    const start = state.paragraph_start orelse return;

    spans_blank(prose[start..end]);
}

fn spans_blank(paragraph: []u8) void {
    assert(paragraph.len <= prose_bytes_max);
    assert(paragraph.len > 0);

    var position: u32 = 0;

    for (0..paragraph.len + 1) |_| {
        const tick = tick_find(paragraph, position) orelse return;
        const length = run_count(paragraph, tick);

        if (run_find(paragraph, .{ .index = tick + length, .length = length })) |close| {
            blank(paragraph[tick .. close + length]);
            position = close + length;
        } else {
            position = tick + length;
        }
    }

    unreachable;
}

fn tick_find(text: []const u8, start: u32) ?u32 {
    assert(start <= text.len);
    assert(text.len <= prose_bytes_max);

    const found = std.mem.findScalarPos(u8, text, start, '`') orelse return null;
    const tick: u32 = @intCast(found);

    assert(text[tick] == '`');

    return tick;
}

fn run_find(text: []const u8, run: Run) ?u32 {
    assert(run.length > 0);
    assert(run.index <= text.len);

    var position = run.index;

    for (0..text.len + 1) |_| {
        const tick = tick_find(text, position) orelse return null;
        const length = run_count(text, tick);

        if (length == run.length) return tick;

        position = tick + length;
    }

    unreachable;
}

fn run_count(text: []const u8, index: u32) u32 {
    assert(index < text.len);
    assert(text.len <= prose_bytes_max);

    const marker = text[index];

    var count: u32 = 0;

    for (text[index..]) |byte| {
        if (byte != marker) break;

        count += 1;
    }

    assert(count >= 1);

    return count;
}

fn fence_open(line: []const u8) ?Fence {
    assert(std.mem.findScalar(u8, line, '\n') == null);

    const indent = space_count(line);

    if (indent == line.len) return null;

    const marker = line[indent];

    if (marker != '`') {
        if (marker != '~') return null;
    }

    const length = run_count(line, indent);

    if (length < fence_length_min) return null;

    if (marker == '`') {
        if (std.mem.findScalar(u8, line[indent + length ..], '`') != null) return null;
    }

    return .{ .indent = indent, .length = length, .marker = marker };
}

fn is_fence_close(line: []const u8, fence: Fence) bool {
    assert(std.mem.findScalar(u8, line, '\n') == null);
    assert(fence.length >= fence_length_min);

    const trimmed = std.mem.trim(u8, line, " ");

    if (trimmed.len < fence.length) return false;
    if (!std.mem.allEqual(u8, trimmed, fence.marker)) return false;

    return space_count(line) <= fence.indent + fence_indent_max;
}

fn is_blank_line(line: []const u8) bool {
    assert(std.mem.findScalar(u8, line, '\n') == null);
    assert(line.len <= prose_bytes_max);

    return std.mem.allEqual(u8, line, ' ');
}

fn space_count(line: []const u8) u32 {
    assert(line.len <= prose_bytes_max);

    var count: u32 = 0;

    for (line) |byte| {
        if (byte != ' ') break;

        count += 1;
    }

    assert(count <= line.len);

    return count;
}

fn blank(bytes: []u8) void {
    assert(bytes.len <= prose_bytes_max);

    for (bytes) |*byte| {
        if (byte.* != '\n') byte.* = ' ';
    }
}

fn style_check(field: Field, text: []const u8) ?Problem {
    assert(text.len > 0);
    assert(point_count(text) <= limits.comment_length_max);

    if (has_control(text)) return detail(field, "has a control character.");

    if (has_point(text, point_dash_em)) {
        return detail(field, "has an em dash; use a comma, colon, or period.");
    }

    if (has_point(text, point_dash_en)) {
        return detail(field, "has an en dash; use \"to\" or a hyphen.");
    }

    if (has_pictograph(text)) return detail(field, "has an emoji; remove it.");
    return null;
}

fn filler_check(field: Field, text: []const u8) ?Problem {
    assert(field != .label);
    assert(field != .project_name);
    assert(text.len > 0);
    assert(point_count(text) <= limits.comment_length_max);

    const filler = filler_find(text) orelse return null;

    return Problem.init(problem_field(field), &.{
        field_name(field),
        " uses the filler \"",
        filler,
        "\"; cut it.",
    });
}

fn detail(field: Field, comptime suffix: []const u8) Problem {
    comptime assert(suffix.len > 0);
    comptime assert(suffix[suffix.len - 1] == '.');

    return Problem.init(problem_field(field), &.{ field_name(field), " ", suffix });
}

const Measure = struct {
    found: u32,
    limit: u32,
};

fn problem_length(field: Field, measure: Measure) Problem {
    assert(measure.found > measure.limit);
    assert(measure.limit > 0);

    const found = Decimal.init(measure.found);
    const limit = Decimal.init(measure.limit);

    return Problem.init(problem_field(field), &.{
        field_name(field),
        " is ",
        found.slice(),
        " characters; the limit is ",
        limit.slice(),
        ".",
    });
}

fn field_name(field: Field) []const u8 {
    return switch (field) {
        .comment => "Comment",
        .description => "Description",
        .label => "Label",
        .project_name => "Project name",
        .title => "Title",
    };
}

fn problem_field(field: Field) Problem.Field {
    return switch (field) {
        .comment => .comment,
        .description => .description,
        .label => .label,
        .project_name => .project_name,
        .title => .title,
    };
}

fn is_in(ranges: []const unicode.Range, point: u21) bool {
    assert(ranges.len > 0);
    assert(ranges.len < std.math.maxInt(u32));

    var low: u32 = 0;
    var high: u32 = @intCast(ranges.len);

    for (0..search_steps_max) |_| {
        if (low >= high) return false;

        const middle = low + @divFloor(high - low, 2);
        const range = ranges[middle];

        if (point < range.first) {
            high = middle;
        } else if (point > range.last) {
            low = middle + 1;
        } else {
            return true;
        }
    }

    unreachable;
}

fn is_blank(text: []const u8) bool {
    assert(text.len <= limits.text_bytes_max);

    var iterator = std.unicode.Utf8View.initUnchecked(text).iterator();

    for (0..text.len + 1) |_| {
        const point = iterator.nextCodepoint() orelse return true;
        if (!is_space_point(point)) return false;
    }

    unreachable;
}

fn is_trimmed(text: []const u8) bool {
    assert(text.len > 0);
    assert(text.len <= limits.text_bytes_max);

    var iterator = std.unicode.Utf8View.initUnchecked(text).iterator();

    const first = iterator.nextCodepoint() orelse unreachable;

    if (is_space_point(first)) return false;

    var start = text.len - 1;

    for (0..limits.point_bytes_max) |_| {
        if (text[start] & 0xc0 != 0x80) break;

        start -= 1;
    }

    const last = std.unicode.utf8Decode(text[start..]) catch unreachable;
    return !is_space_point(last);
}

fn is_label_shaped(text: []const u8) bool {
    assert(text.len > 0);
    assert(text.len <= limits.text_bytes_max);

    if (!std.ascii.isLower(text[0])) return false;

    for (text[1..]) |byte| {
        if (std.ascii.isLower(byte)) continue;
        if (std.ascii.isDigit(byte)) continue;
        if (byte != '-') return false;
    }

    return true;
}

fn is_terminator(point: u21) bool {
    if (point == '\n') return true;
    if (point == '\r') return true;
    if (point == point_line_separator) return true;

    return point == point_paragraph_separator;
}

fn has_heading(text: []const u8) bool {
    assert(text.len <= limits.text_bytes_max);
    assert(heading_depth_max > 0);

    var iterator = std.unicode.Utf8View.initUnchecked(text).iterator();
    var counting = true;
    var hashes: u32 = 0;

    for (0..text.len + 1) |_| {
        const point = iterator.nextCodepoint() orelse return false;

        if (counting) {
            if (point == '#') {
                hashes += 1;

                if (hashes > heading_depth_max) counting = false;

                continue;
            }

            if (hashes > 0) {
                if (is_space_point(point)) return true;
            }

            counting = false;
        }

        if (is_terminator(point)) {
            counting = true;
            hashes = 0;
        }
    }

    unreachable;
}

fn has_control(text: []const u8) bool {
    assert(text.len <= limits.text_bytes_max);
    assert(text.len > 0);

    var iterator = std.unicode.Utf8View.initUnchecked(text).iterator();

    for (0..text.len + 1) |_| {
        const point = iterator.nextCodepoint() orelse return false;

        if (point < 0x20) {
            if (point != '\n') return true;
        }

        if (point >= 0x7f) {
            if (point <= 0x9f) return true;
        }
    }

    unreachable;
}

fn has_point(text: []const u8, point: u21) bool {
    assert(text.len <= limits.text_bytes_max);
    assert(point >= 0x80);

    var encoded: [4]u8 = undefined;

    const length = std.unicode.utf8Encode(point, &encoded) catch unreachable;
    return std.mem.find(u8, text, encoded[0..length]) != null;
}

fn has_pictograph(text: []const u8) bool {
    assert(text.len <= limits.text_bytes_max);
    assert(unicode.pictographs.len > 0);

    var iterator = std.unicode.Utf8View.initUnchecked(text).iterator();

    for (0..text.len + 1) |_| {
        const point = iterator.nextCodepoint() orelse return false;
        if (is_in(&unicode.pictographs, point)) return true;
    }

    unreachable;
}

fn filler_find(text: []const u8) ?[]const u8 {
    assert(text.len > 0);
    assert(point_count(text) <= limits.comment_length_max);

    var lowered: [lowered_count_max]u21 = undefined;

    const count = lowered_fill(text, &lowered);

    for (fillers) |phrase| {
        if (is_phrase_found(lowered[0..count], phrase)) return phrase;
    }

    return null;
}

fn lowered_fill(text: []const u8, lowered: *[lowered_count_max]u21) u32 {
    assert(text.len > 0);
    assert(point_count(text) * 2 <= lowered_count_max);

    var iterator = std.unicode.Utf8View.initUnchecked(text).iterator();
    var count: u32 = 0;

    for (0..text.len + 1) |_| {
        const point = iterator.nextCodepoint() orelse break;

        if (point == point_i_dotted) {
            lowered[count] = 'i';
            lowered[count + 1] = point_dot_above;
            count += 2;

            continue;
        }

        lowered[count] = lowered_point(point);
        count += 1;
    }

    assert(count >= point_count(text));
    assert(count <= lowered_count_max);

    return count;
}

fn lowered_point(point: u21) u21 {
    assert(point <= 0x10ffff);
    assert(point != point_i_dotted);

    const lowered: u21 = switch (point) {
        'A'...'Z' => point + ('a' - 'A'),
        point_kelvin => 'k',
        point_quote_curly => '\'',
        else => point,
    };

    assert(lowered != point_kelvin);
    assert(lowered != point_quote_curly);

    return lowered;
}

fn is_phrase_found(points: []const u21, phrase: []const u8) bool {
    assert(phrase.len > 0);
    assert(points.len <= lowered_count_max);

    if (points.len < phrase.len) return false;

    for (0..points.len - phrase.len + 1) |start| {
        if (!is_phrase_at(points, phrase, start)) continue;
        if (is_bounded(points, .{ .start = start, .end = start + phrase.len })) return true;
    }

    return false;
}

fn is_phrase_at(points: []const u21, phrase: []const u8, start: usize) bool {
    assert(start + phrase.len <= points.len);
    assert(phrase.len > 0);

    for (phrase, 0..) |byte, offset| {
        if (points[start + offset] != byte) return false;
    }

    return true;
}

const Span = struct {
    start: usize,
    end: usize,
};

fn is_bounded(points: []const u21, span: Span) bool {
    assert(span.start < span.end);
    assert(span.end <= points.len);

    if (span.start > 0) {
        if (is_word_point(points[span.start - 1])) return false;
    }

    if (span.end < points.len) {
        if (is_word_point(points[span.end])) return false;
    }

    return true;
}

const Vector = struct {
    field: Field,
    text: []const u8,
    message: ?[]const u8,
};

test "the rules agree with the vectors the frontend checks" {
    const source = try std.Io.Dir.cwd().readFileAlloc(
        std.testing.io,
        "web/src/domain/text_rules.vectors.json",
        std.testing.allocator,
        .limited(256 * 1024),
    );

    defer std.testing.allocator.free(source);

    const parsed = try std.json.parseFromSlice([]const Vector, std.testing.allocator, source, .{
        .allocate = .alloc_always,
        .duplicate_field_behavior = .@"error",
        .ignore_unknown_fields = false,
        .max_value_len = null,
        .parse_numbers = true,
    });

    defer parsed.deinit();

    var failures: u32 = 0;

    for (parsed.value) |*vector| {
        const problem = vector_check(vector);

        if (!vector_matches(vector, problem)) {
            const message: ?[]const u8 = if (problem) |found| found.message() else null;

            std.debug.print("text: {t} \"{s}\": expected {?s}, found {?s}\n", .{
                vector.field,
                vector.text,
                vector.message,
                message,
            });

            failures += 1;
        }
    }

    try std.testing.expect(parsed.value.len >= 60);
    try std.testing.expectEqual(@as(u32, 0), failures);
}

fn vector_check(vector: *const Vector) ?Problem {
    assert(vector.text.len <= limits.text_bytes_max);

    return switch (vector.field) {
        .comment => comment_check(vector.text),
        .description => description_check(vector.text),
        .label => label_check(vector.text),
        .project_name => project_name_check(vector.text),
        .title => title_check(vector.text),
    };
}

fn vector_matches(vector: *const Vector, problem: ?Problem) bool {
    assert(vector.text.len <= limits.text_bytes_max);

    if (problem) |*found| assert(found.length > 0);

    const expected = vector.message orelse return problem == null;
    const found = problem orelse return false;

    return std.mem.eql(u8, expected, found.message());
}

test point_count {
    try std.testing.expectEqual(@as(u32, 0), point_count(""));
    try std.testing.expectEqual(@as(u32, 5), point_count("delve"));
    try std.testing.expectEqual(@as(u32, 1), point_count("\u{1d400}"));
    try std.testing.expectEqual(@as(u32, 4), point_count("caf\u{e9}"));
}

test is_word_point {
    try std.testing.expect(is_word_point('a'));
    try std.testing.expect(is_word_point('7'));
    try std.testing.expect(is_word_point(0x1d400));
    try std.testing.expect(!is_word_point(' '));
    try std.testing.expect(!is_word_point(point_dot_above));
    try std.testing.expect(!is_word_point('\''));
}

test is_space_point {
    try std.testing.expect(is_space_point(' '));
    try std.testing.expect(is_space_point(0xa0));
    try std.testing.expect(is_space_point(0xfeff));
    try std.testing.expect(!is_space_point(0x85));
    try std.testing.expect(!is_space_point('x'));
}

test title_check {
    try std.testing.expectEqual(@as(?Problem, null), title_check("Retry failed uploads"));

    const period = title_check("Retry failed uploads.") orelse return error.ProblemMissing;

    try std.testing.expectEqualStrings("Title ends with a period; remove it.", period.message());
    try std.testing.expectEqual(Problem.Field.title, period.field);
}

test comment_check {
    const empty = comment_check(" \n\u{3000}") orelse return error.ProblemMissing;

    const filler = comment_check("It\u{2019}s worth noting the retry loop.") orelse {
        return error.ProblemMissing;
    };

    try std.testing.expectEqualStrings("Comment is empty.", empty.message());

    try std.testing.expectEqualStrings(
        "Comment uses the filler \"it's worth noting\"; cut it.",
        filler.message(),
    );
}

test description_check {
    try std.testing.expectEqual(@as(?Problem, null), description_check(""));
    try std.testing.expectEqual(@as(?Problem, null), description_check("Line one.\nLine two."));

    const heading = description_check("Steps\n## Reproduce") orelse return error.ProblemMissing;

    try std.testing.expectEqualStrings(
        "Description has a heading; write plain sentences.",
        heading.message(),
    );
}

test prose_blank {
    var buffer: [prose_bytes_max]u8 = undefined;

    try std.testing.expectEqualStrings("a         c", prose_blank("a `**b**` c", &buffer));

    try std.testing.expectEqualStrings(
        "x\n   \n   \n   \n# z",
        prose_blank("x\n```\n# y\n```\n# z", &buffer),
    );

    try std.testing.expectEqualStrings(
        "one `x\n\n**y**` two",
        prose_blank("one `x\n\n**y**` two", &buffer),
    );

    try std.testing.expectEqual(@as(?Problem, null), description_check("Use `**kwargs` here."));
}

test label_check {
    try std.testing.expectEqual(@as(?Problem, null), label_check("needs-triage"));

    const capital = label_check("Bug") orelse return error.ProblemMissing;

    try std.testing.expectEqualStrings(label_message, capital.message());
}

test project_name_check {
    try std.testing.expectEqual(@as(?Problem, null), project_name_check("Billing API"));

    const spaced = project_name_check(" Billing") orelse return error.ProblemMissing;

    try std.testing.expectEqualStrings(
        "Project name starts or ends with a space.",
        spaced.message(),
    );
}

test "a project name may hold each filler phrase that a title refuses" {
    for (fillers) |phrase| {
        const problem = title_check(phrase) orelse return error.ProblemMissing;

        try std.testing.expectEqual(Problem.Field.title, problem.field);
        try std.testing.expectEqual(@as(?Problem, null), project_name_check(phrase));
    }
}

test is_label_name {
    try std.testing.expect(is_label_name("ux"));
    try std.testing.expect(!is_label_name("9lives"));
    try std.testing.expect(!is_label_name("a-very-long-label-name-past-24"));
}
