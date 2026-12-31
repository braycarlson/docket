const std = @import("std");
const fuzz = @import("testing/fuzz.zig");
const http = @import("http.zig");

const assert = std.debug.assert;
const body_bytes_max: u32 = 512;
const path_bytes_max: u32 = 48;
const soup_bytes_max: u32 = 256;

const fragments = [_][]const u8{
    "GET ",
    "POST ",
    "/",
    "/api/changes",
    "?after=",
    " HTTP/1.1",
    " HTTP/1.0",
    "\r\n",
    "\r\n\r\n",
    "Host: ",
    "Content-Length: ",
    "Transfer-Encoding: chunked",
    "Origin: http://127.0.0.1:4747",
    ": ",
    "9",
    "99999999999",
    "-",
    "x",
    " ",
    "\t",
    "\x00",
    "\x7f",
};

const methods = [_]http.Method{ .delete, .get, .head, .options, .patch, .post, .put };

const Built = struct {
    bytes: [http.request_bytes_max]u8,
    length: u32,
    method: http.Method,
    path_start: u32,
    path_length: u32,
    body_length: u32,
};

pub fn run(campaign: *const fuzz.Campaign) !void {
    assert(campaign.events_max > 0);
    assert(fragments.len > 0);

    var prng = std.Random.DefaultPrng.init(campaign.seed);

    const random = prng.random();

    var soup: [soup_bytes_max]u8 = undefined;
    var built: Built = undefined;

    for (0..campaign.events_max) |_| {
        const length = soup_build(random, &soup);

        soup_check(soup[0..length]);
        request_build(random, &built);
        try request_check(&built);
    }
}

fn soup_build(random: std.Random, soup: *[soup_bytes_max]u8) u32 {
    assert(soup.len == soup_bytes_max);
    assert(fragments.len > 1);

    var length: u32 = 0;

    for (0..soup_bytes_max) |_| {
        const fragment = fragments[random.uintLessThan(u32, fragments.len)];

        if (length + fragment.len > soup_bytes_max) break;

        @memcpy(soup[length..][0..fragment.len], fragment);
        length += @intCast(fragment.len);
    }

    assert(length <= soup_bytes_max);

    return length;
}

fn soup_check(bytes: []const u8) void {
    assert(bytes.len <= soup_bytes_max);

    const request = http.parse(bytes) catch |err| switch (err) {
        error.HeadIncomplete,
        error.HeadMalformed,
        error.HeadTooLarge,
        error.LengthInvalid,
        error.LengthTooLarge,
        error.TransferEncodingUnsupported,
        error.VersionUnsupported,
        => return,
    };

    assert(request.head_length <= bytes.len);
    assert(request.content_length <= http.body_bytes_max);
    assert(request.path.len > 0);
    assert(request.path[0] == '/');
}

fn request_build(random: std.Random, built: *Built) void {
    assert(methods.len > 0);
    assert(path_bytes_max > 1);

    var writer: std.Io.Writer = .fixed(&built.bytes);

    built.method = methods[random.uintLessThan(u32, methods.len)];
    built.body_length = random.uintLessThan(u32, body_bytes_max);

    var name: [16]u8 = undefined;

    writer.print("{s} ", .{std.ascii.upperString(&name, @tagName(built.method))}) catch unreachable;

    built.path_start = @intCast(writer.end);
    built.path_length = random.intRangeAtMost(u32, 1, path_bytes_max);

    writer.writeByte('/') catch unreachable;

    for (1..built.path_length) |_| {
        writer.writeByte(random.intRangeAtMost(u8, 'a', 'z')) catch unreachable;
    }

    writer.print(" HTTP/1.1\r\nhOsT: 127.0.0.1:4747\r\nContent-Length: {d}\r\n", .{
        built.body_length,
    }) catch unreachable;

    if (random.boolean()) writer.writeAll("Mcp-Method: tools/call\r\n") catch unreachable;
    if (random.boolean()) writer.writeAll("X-Unrelated-Header-Name: value\t\r\n") catch unreachable;

    writer.writeAll("\r\n") catch unreachable;

    for (0..built.body_length) |_| writer.writeByte(random.int(u8)) catch unreachable;

    built.length = @intCast(writer.end);

    assert(built.length <= http.request_bytes_max);
}

fn request_check(built: *const Built) !void {
    assert(built.length > 0);
    assert(built.path_length > 0);

    const bytes = built.bytes[0..built.length];
    const request = try http.parse(bytes);
    const path = bytes[built.path_start..][0..built.path_length];

    try std.testing.expectEqual(built.method, request.method);
    try std.testing.expectEqualStrings(path, request.path);
    try std.testing.expectEqualStrings("127.0.0.1:4747", request.host.?);
    try std.testing.expectEqual(built.body_length, request.content_length);
    try std.testing.expectEqual(built.length, request.length());
    try std.testing.expectEqual(built.body_length, @as(u32, @intCast(request.body(bytes).len)));

    if (request.mcp_method) |method| try std.testing.expectEqualStrings("tools/call", method);
}

test "the parser survives noise and reads every well-formed request exactly" {
    const campaign: fuzz.Campaign = .{ .events_max = 512, .seed = std.testing.random_seed };

    try run(&campaign);
}
