const std = @import("std");

const assert = std.debug.assert;
const linux = std.os.linux;

pub const body_bytes_max: u32 = 64 * 1024;
pub const head_bytes_max: u32 = 16 * 1024;
pub const header_count_max: u32 = 64;
pub const header_name_bytes_max: u32 = 32;
pub const request_bytes_max: u32 = head_bytes_max + body_bytes_max;

pub const Method = enum {
    delete,
    get,
    head,
    options,
    other,
    patch,
    post,
    put,
};

pub const Status = enum(u16) {
    ok = 200,
    accepted = 202,
    bad_request = 400,
    forbidden = 403,
    not_found = 404,
    method_not_allowed = 405,
    length_required = 411,
    content_too_large = 413,
    headers_too_large = 431,
    service_unavailable = 503,

    pub fn reason(status: Status) []const u8 {
        return switch (status) {
            .ok => "OK",
            .accepted => "Accepted",
            .bad_request => "Bad Request",
            .forbidden => "Forbidden",
            .not_found => "Not Found",
            .method_not_allowed => "Method Not Allowed",
            .length_required => "Length Required",
            .content_too_large => "Content Too Large",
            .headers_too_large => "Request Header Fields Too Large",
            .service_unavailable => "Service Unavailable",
        };
    }
};

pub const Request = struct {
    method: Method,
    path: []const u8,
    query: []const u8,
    head_length: u32,
    content_length: u32,
    accept: []const u8,
    content_type: []const u8,
    host: ?[]const u8,
    origin: ?[]const u8,
    event_id_last: ?[]const u8,
    mcp_method: ?[]const u8,
    mcp_name: ?[]const u8,
    mcp_protocol_version: ?[]const u8,
    mcp_session_id: ?[]const u8,
    close: bool,

    pub fn length(request: *const Request) u32 {
        assert(request.head_length <= head_bytes_max);
        assert(request.content_length <= body_bytes_max);

        return request.head_length + request.content_length;
    }

    pub fn body(request: *const Request, bytes: []const u8) []const u8 {
        assert(bytes.len >= request.length());
        assert(request.head_length > 0);

        return bytes[request.head_length..request.length()];
    }

    pub fn query_value(request: *const Request, name: []const u8) ?[]const u8 {
        assert(name.len > 0);
        assert(request.query.len <= head_bytes_max);

        var pairs = std.mem.splitScalar(u8, request.query, '&');

        for (0..request.query.len + 1) |_| {
            const pair = pairs.next() orelse return null;
            const equals = std.mem.findScalar(u8, pair, '=') orelse continue;

            if (std.mem.eql(u8, pair[0..equals], name)) return pair[equals + 1 ..];
        }

        return null;
    }
};

pub const ParseError = error{
    HeadIncomplete,
    HeadMalformed,
    HeadTooLarge,
    LengthInvalid,
    LengthTooLarge,
    TransferEncodingUnsupported,
    VersionUnsupported,
};

pub fn parse(bytes: []const u8) ParseError!Request {
    assert(bytes.len <= request_bytes_max);
    assert(head_bytes_max > 4);

    const window = bytes[0..@min(bytes.len, head_bytes_max)];

    const end = std.mem.find(u8, window, "\r\n\r\n") orelse {
        if (bytes.len >= head_bytes_max) return error.HeadTooLarge;
        return error.HeadIncomplete;
    };

    var lines = std.mem.splitSequence(u8, bytes[0..end], "\r\n");

    const line = lines.next() orelse return error.HeadMalformed;

    var request = try request_line_parse(line);

    request.head_length = @intCast(end + 4);

    for (0..header_count_max + 1) |count| {
        const header = lines.next() orelse break;

        if (count == header_count_max) return error.HeadTooLarge;

        try header_apply(&request, header);
    } else unreachable;

    assert(request.head_length <= head_bytes_max);
    assert(request.content_length <= body_bytes_max);

    return request;
}

fn request_line_parse(line: []const u8) ParseError!Request {
    assert(line.len <= head_bytes_max);
    assert(head_bytes_max > 0);

    var parts = std.mem.splitScalar(u8, line, ' ');

    const method_text = parts.next() orelse return error.HeadMalformed;
    const target = parts.next() orelse return error.HeadMalformed;
    const version = parts.next() orelse return error.HeadMalformed;

    if (parts.next() != null) return error.HeadMalformed;
    if (!std.mem.eql(u8, version, "HTTP/1.1")) return error.VersionUnsupported;
    if (target.len == 0) return error.HeadMalformed;
    if (target[0] != '/') return error.HeadMalformed;

    for (target) |byte| {
        if (byte <= ' ') return error.HeadMalformed;
        if (byte >= 0x7f) return error.HeadMalformed;
    }

    const method = method_of(method_text);
    const question = std.mem.findScalar(u8, target, '?');

    return .{
        .method = method,
        .path = if (question) |index| target[0..index] else target,
        .query = if (question) |index| target[index + 1 ..] else "",
        .head_length = 0,
        .content_length = 0,
        .accept = "",
        .content_type = "",
        .host = null,
        .origin = null,
        .event_id_last = null,
        .mcp_method = null,
        .mcp_name = null,
        .mcp_protocol_version = null,
        .mcp_session_id = null,
        .close = false,
    };
}

fn method_of(text: []const u8) Method {
    assert(text.len <= head_bytes_max);

    const methods = [_]struct { name: []const u8, method: Method }{
        .{ .name = "DELETE", .method = .delete },
        .{ .name = "GET", .method = .get },
        .{ .name = "HEAD", .method = .head },
        .{ .name = "OPTIONS", .method = .options },
        .{ .name = "PATCH", .method = .patch },
        .{ .name = "POST", .method = .post },
        .{ .name = "PUT", .method = .put },
    };

    for (methods) |entry| {
        if (std.mem.eql(u8, entry.name, text)) return entry.method;
    }

    return .other;
}

fn header_apply(request: *Request, line: []const u8) ParseError!void {
    assert(line.len <= head_bytes_max);
    assert(request.head_length > 0);

    const colon = std.mem.findScalar(u8, line, ':') orelse return error.HeadMalformed;
    const name = line[0..colon];
    const value = std.mem.trim(u8, line[colon + 1 ..], " \t");

    if (name.len == 0) return error.HeadMalformed;

    for (name) |byte| {
        if (!is_token_byte(byte)) return error.HeadMalformed;
    }

    for (value) |byte| {
        if (byte < ' ') {
            if (byte != '\t') return error.HeadMalformed;
        }

        if (byte == 0x7f) return error.HeadMalformed;
    }

    if (name.len > header_name_bytes_max) return;

    var lowered: [header_name_bytes_max]u8 = undefined;

    const header = std.ascii.lowerString(&lowered, name);

    if (std.mem.eql(u8, header, "content-length")) return content_length_apply(request, value);
    if (std.mem.eql(u8, header, "transfer-encoding")) return error.TransferEncodingUnsupported;
    if (std.mem.eql(u8, header, "accept")) request.accept = value;

    if (std.mem.eql(u8, header, "connection")) request.close = std.ascii.eqlIgnoreCase(
        value,
        "close",
    );

    if (std.mem.eql(u8, header, "content-type")) request.content_type = value;
    if (std.mem.eql(u8, header, "host")) try once(&request.host, value);
    if (std.mem.eql(u8, header, "last-event-id")) request.event_id_last = value;
    if (std.mem.eql(u8, header, "mcp-method")) request.mcp_method = value;
    if (std.mem.eql(u8, header, "mcp-name")) request.mcp_name = value;
    if (std.mem.eql(u8, header, "mcp-protocol-version")) request.mcp_protocol_version = value;
    if (std.mem.eql(u8, header, "mcp-session-id")) request.mcp_session_id = value;
    if (std.mem.eql(u8, header, "origin")) try once(&request.origin, value);
}

fn content_length_apply(request: *Request, value: []const u8) ParseError!void {
    assert(value.len <= head_bytes_max);
    assert(body_bytes_max > 0);

    if (value.len == 0) return error.LengthInvalid;
    if (value.len > 10) return error.LengthTooLarge;

    for (value) |byte| {
        if (!std.ascii.isDigit(byte)) return error.LengthInvalid;
    }

    const length = std.fmt.parseInt(u64, value, 10) catch return error.LengthInvalid;

    if (length > body_bytes_max) return error.LengthTooLarge;
    if (request.content_length != 0) return error.LengthInvalid;

    request.content_length = @intCast(length);
}

fn once(slot: *?[]const u8, value: []const u8) ParseError!void {
    assert(value.len <= head_bytes_max);

    if (slot.* != null) return error.HeadMalformed;

    slot.* = value;
}

fn is_token_byte(byte: u8) bool {
    if (std.ascii.isAlphanumeric(byte)) return true;
    return std.mem.findScalar(u8, "!#$%&'*+-.^_`|~", byte) != null;
}

pub const Head = struct {
    status: Status,
    content_type: []const u8,
    body: Body,
    cache: Cache,
    close: bool,
    extra: []const Header,

    pub const Body = union(enum) {
        chunked,
        length: u64,
        stream,
    };

    pub const Cache = enum { immutable, none, revalidate };
};

pub const Header = struct {
    name: []const u8,
    value: []const u8,
};

pub fn head_write(writer: *std.Io.Writer, head: *const Head) std.Io.Writer.Error!void {
    assert(head.content_type.len > 0);
    assert(head.extra.len <= header_count_max);

    try writer.print("HTTP/1.1 {d} {s}\r\n", .{ @backingInt(head.status), head.status.reason() });
    try writer.print("Content-Type: {s}\r\n", .{head.content_type});

    switch (head.body) {
        .chunked => try writer.writeAll("Transfer-Encoding: chunked\r\n"),
        .length => |length| try writer.print("Content-Length: {d}\r\n", .{length}),
        .stream => {},
    }

    const cache = switch (head.cache) {
        .immutable => "public, max-age=31536000, immutable",
        .none => "no-store",
        .revalidate => "no-cache",
    };

    try writer.print("Cache-Control: {s}\r\n", .{cache});
    try writer.writeAll("X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n");

    for (head.extra) |header| try writer.print("{s}: {s}\r\n", .{ header.name, header.value });

    if (head.close) try writer.writeAll("Connection: close\r\n");

    try writer.writeAll("\r\n");
}

pub const Sink = struct {
    interface: std.Io.Writer,
    socket: linux.fd_t,
    framing: Framing,
    failed: bool,

    pub const Framing = enum { chunked, plain };

    const vtable: std.Io.Writer.VTable = .{
        .drain = drain,
        .flush = std.Io.Writer.defaultFlush,
        .rebase = std.Io.Writer.defaultRebase,
        .sendFile = std.Io.Writer.unimplementedSendFile,
    };

    pub fn init(socket: linux.fd_t, buffer: []u8) Sink {
        assert(socket >= 0);
        assert(buffer.len >= 1024);

        return .{
            .interface = .{ .vtable = &vtable, .buffer = buffer, .end = 0 },
            .socket = socket,
            .framing = .plain,
            .failed = false,
        };
    }

    pub fn chunked_begin(sink: *Sink) std.Io.Writer.Error!void {
        assert(sink.framing == .plain);
        assert(!sink.failed);

        try sink.interface.flush();

        sink.framing = .chunked;
    }

    pub fn finish(sink: *Sink) std.Io.Writer.Error!void {
        assert(sink.socket >= 0);

        try sink.interface.flush();

        if (sink.framing == .chunked) {
            sink.framing = .plain;
            try send_all(sink.socket, "0\r\n\r\n", .blocking);
        }

        assert(sink.interface.end == 0);
    }

    fn drain(
        writer: *std.Io.Writer,
        data: []const []const u8,
        splat: usize,
    ) std.Io.Writer.Error!usize {
        assert(splat < std.math.maxInt(u32));
        const sink: *Sink = @alignCast(@fieldParentPtr("interface", writer));

        assert(data.len > 0);
        assert(sink.socket >= 0);

        var total: u64 = writer.end;

        for (data[0 .. data.len - 1]) |bytes| total += bytes.len;

        total += data[data.len - 1].len * splat;

        if (total == 0) return 0;

        if (sink.framing == .chunked) {
            var size: [24]u8 = undefined;

            const header = std.mem.print(&size, "{x}\r\n", .{total}) catch unreachable;

            try sink.send(header);
        }

        try sink.send(writer.buffer[0..writer.end]);
        writer.end = 0;

        var consumed: u64 = 0;

        for (data[0 .. data.len - 1]) |bytes| {
            try sink.send(bytes);
            consumed += bytes.len;
        }

        for (0..splat) |_| {
            try sink.send(data[data.len - 1]);
            consumed += data[data.len - 1].len;
        }

        if (sink.framing == .chunked) try sink.send("\r\n");

        assert(consumed <= total);

        return @intCast(consumed);
    }

    fn send(sink: *Sink, bytes: []const u8) std.Io.Writer.Error!void {
        assert(bytes.len < std.math.maxInt(u32));
        assert(sink.socket >= 0);

        if (sink.failed) return error.WriteFailed;

        send_all(sink.socket, bytes, .blocking) catch {
            sink.failed = true;

            return error.WriteFailed;
        };
    }
};

pub const Mode = enum { blocking, immediate };

pub fn send_all(socket: linux.fd_t, bytes: []const u8, mode: Mode) std.Io.Writer.Error!void {
    assert(socket >= 0);
    assert(bytes.len < std.math.maxInt(u32));

    const flags: u32 = switch (mode) {
        .blocking => linux.MSG.NOSIGNAL,
        .immediate => linux.MSG.NOSIGNAL | linux.MSG.DONTWAIT,
    };

    var sent: usize = 0;

    for (0..bytes.len + send_retries_max) |_| {
        if (sent == bytes.len) return;

        const result = linux.sendto(socket, bytes[sent..].ptr, bytes.len - sent, flags, null, 0);

        switch (linux.errno(result)) {
            .SUCCESS => sent += result,
            .INTR => continue,
            else => return error.WriteFailed,
        }
    }

    return error.WriteFailed;
}

const send_retries_max: u32 = 64;

test parse {
    const text = "POST /mcp?x=1 HTTP/1.1\r\nHost: 127.0.0.1:4747\r\nContent-Length: 2\r\n" ++
        "MCP-Protocol-Version: 2026-07-28\r\nOrigin: http://127.0.0.1:4747\r\n\r\n{}";

    const request = try parse(text);

    try std.testing.expectEqual(Method.post, request.method);
    try std.testing.expectEqualStrings("/mcp", request.path);
    try std.testing.expectEqualStrings("1", request.query_value("x").?);
    try std.testing.expectEqualStrings("127.0.0.1:4747", request.host.?);
    try std.testing.expectEqualStrings("2026-07-28", request.mcp_protocol_version.?);
    try std.testing.expectEqualStrings("{}", request.body(text));
    try std.testing.expectEqual(@as(u32, text.len), request.length());
}

test ParseError {
    const cases = [_]struct { text: []const u8, err: ParseError }{
        .{ .text = "GET / HTTP/1.1\r\nHost: a\r\n", .err = error.HeadIncomplete },
        .{ .text = "GET / HTTP/1.0\r\n\r\n", .err = error.VersionUnsupported },
        .{ .text = "GET  / HTTP/1.1\r\n\r\n", .err = error.HeadMalformed },
        .{ .text = "GET x HTTP/1.1\r\n\r\n", .err = error.HeadMalformed },
        .{ .text = "GET / HTTP/1.1\r\nHost: a\r\nHost: b\r\n\r\n", .err = error.HeadMalformed },
        .{ .text = "POST / HTTP/1.1\r\nContent-Length: -1\r\n\r\n", .err = error.LengthInvalid },
        .{
            .text = "POST / HTTP/1.1\r\nContent-Length: 99999999\r\n\r\n",
            .err = error.LengthTooLarge,
        },
        .{
            .text = "POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n",
            .err = error.TransferEncodingUnsupported,
        },
        .{ .text = "GET / HTTP/1.1\r\nBad Name: x\r\n\r\n", .err = error.HeadMalformed },
    };

    for (cases) |case| try std.testing.expectError(case.err, parse(case.text));

    const huge: [head_bytes_max]u8 = @splat('a');

    try std.testing.expectError(error.HeadTooLarge, parse(&huge));
}

test head_write {
    var buffer: [512]u8 = undefined;
    var writer: std.Io.Writer = .fixed(&buffer);

    try head_write(&writer, &.{
        .status = .not_found,
        .content_type = "application/json",
        .body = .{ .length = 2 },
        .cache = .none,
        .close = true,
        .extra = &.{},
    });

    const text = writer.buffered();

    try std.testing.expect(std.mem.startsWith(u8, text, "HTTP/1.1 404 Not Found\r\n"));
    try std.testing.expect(std.mem.find(u8, text, "Content-Length: 2\r\n") != null);
    try std.testing.expect(std.mem.endsWith(u8, text, "Connection: close\r\n\r\n"));
}
