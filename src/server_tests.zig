const std = @import("std");
const assets = @import("testing/assets.zig");
const http = @import("http.zig");
const json = @import("json");
const journal_module = @import("journal.zig");
const server_module = @import("server.zig");
const store_module = @import("store.zig");
const tracker_module = @import("tracker.zig");
const wire = @import("wire.zig");

const assert = std.debug.assert;
const linux = std.os.linux;
const testing = std.testing;
const Journal = journal_module.Journal;

const Tracker = tracker_module.TrackerType(.{
    .change_count_max = 64,
    .comment_count_max = 16,
    .comment_text_bytes_max = 4096,
    .event_count_max = 128,
    .issue_count_max = 32,
});

const Store = store_module.StoreType(Tracker);
const Server = server_module.ServerType(Tracker, assets);
const loopback: u32 = 0x7f00_0001;
const message_bytes_max: u32 = 8192;
const response_bytes_max: u32 = 1 << 20;
const ticks_max: u32 = 64;

const temporary_options: std.Io.Dir.OpenOptions = .{
    .access_sub_paths = true,
    .follow_symlinks = true,
    .iterate = false,
};

const Target = struct {
    method: http.Method,
    path: []const u8,
};

const ToolCase = struct {
    arguments: []const u8,
    expected: []const u8,
    name: []const u8,
    unexpected: ?[]const u8 = null,
};

const Response = struct {
    bytes: []const u8,

    fn expect(response: Response, needle: []const u8) !void {
        assert(needle.len > 0);
        assert(response.bytes.len <= response_bytes_max);

        if (std.mem.find(u8, response.bytes, needle) != null) return;

        std.debug.print("missing {s} in:\n{s}\n", .{ needle, response.bytes });

        return error.TextMissing;
    }

    fn expect_not(response: Response, needle: []const u8) !void {
        assert(needle.len > 0);
        assert(response.bytes.len <= response_bytes_max);

        if (std.mem.find(u8, response.bytes, needle) == null) return;

        std.debug.print("unexpected {s} in:\n{s}\n", .{ needle, response.bytes });

        return error.TextUnexpected;
    }
};

const Fixture = struct {
    temporary: testing.TmpDir,
    tracker: *Tracker,
    journal: *Journal,
    store: *Store,
    server: *Server,
    host: [32]u8,
    host_length: u8,

    fn init(fixture: *Fixture) !void {
        assert(Tracker.Issues.capacity_max > 0);

        fixture.temporary = testing.tmpDir(temporary_options);
        errdefer fixture.temporary.cleanup();

        fixture.tracker = try testing.allocator.create(Tracker);
        errdefer testing.allocator.destroy(fixture.tracker);

        fixture.journal = try testing.allocator.create(Journal);
        errdefer testing.allocator.destroy(fixture.journal);

        fixture.store = try testing.allocator.create(Store);
        errdefer testing.allocator.destroy(fixture.store);

        fixture.server = try testing.allocator.create(Server);
        errdefer testing.allocator.destroy(fixture.server);

        fixture.tracker.init();

        try fixture.journal.open(testing.io, fixture.temporary.dir, "docket.journal");
        errdefer fixture.journal.close(testing.io);

        fixture.store.init(fixture.tracker, fixture.journal);

        try fixture.server.init(fixture.store, testing.io, 0);

        const host = try std.mem.print(&fixture.host, "127.0.0.1:{d}", .{fixture.server.port});

        fixture.host_length = @intCast(host.len);

        assert(fixture.server.port > 0);
    }

    fn deinit(fixture: *Fixture) void {
        assert(fixture.host_length > 0);
        assert(fixture.server.port > 0);

        fixture.server.deinit();
        fixture.journal.close(testing.io);
        fixture.temporary.cleanup();
        testing.allocator.destroy(fixture.server);
        testing.allocator.destroy(fixture.store);
        testing.allocator.destroy(fixture.journal);
        testing.allocator.destroy(fixture.tracker);
    }

    fn host_text(fixture: *const Fixture) []const u8 {
        assert(fixture.host_length > 0);
        assert(fixture.host_length <= fixture.host.len);

        return fixture.host[0..fixture.host_length];
    }

    fn connect(fixture: *Fixture) !linux.fd_t {
        assert(fixture.server.port > 0);
        assert(fixture.server.listener >= 0);

        const created = linux.socket(linux.AF.INET, linux.SOCK.STREAM | linux.SOCK.CLOEXEC, 0);

        if (linux.errno(created) != .SUCCESS) return error.SocketFailed;

        const socket: linux.fd_t = @intCast(created);

        const address: linux.sockaddr.in = .{
            .port = std.mem.nativeToBig(u16, fixture.server.port),
            .addr = std.mem.nativeToBig(u32, loopback),
        };

        const connected = linux.connect(socket, @ptrCast(&address), @sizeOf(linux.sockaddr.in));

        if (linux.errno(connected) != .SUCCESS) return error.ConnectFailed;

        fixture.server.tick(0);

        return socket;
    }

    fn exchange(
        fixture: *Fixture,
        socket: linux.fd_t,
        message: []const u8,
        buffer: []u8,
    ) !Response {
        assert(socket >= 0);
        assert(message.len > 0);
        assert(buffer.len > 0);

        const sent = linux.sendto(socket, message.ptr, message.len, linux.MSG.NOSIGNAL, null, 0);

        if (linux.errno(sent) != .SUCCESS) return error.SendFailed;
        return .{ .bytes = fixture.receive(socket, buffer) };
    }

    fn receive(fixture: *Fixture, socket: linux.fd_t, buffer: []u8) []const u8 {
        assert(socket >= 0);
        assert(buffer.len > 0);

        var length: usize = 0;

        for (0..ticks_max) |_| {
            fixture.server.tick(0);

            const unused = buffer[length..];

            const received = linux.recvfrom(
                socket,
                unused.ptr,
                unused.len,
                linux.MSG.DONTWAIT,
                null,
                null,
            );

            if (linux.errno(received) != .SUCCESS) continue;
            if (received == 0) break;

            length += received;
        }

        assert(length <= buffer.len);

        return buffer[0..length];
    }

    fn request(fixture: *Fixture, target: Target, body: []const u8, buffer: []u8) !Response {
        assert(target.path[0] == '/');
        assert(body.len <= message_bytes_max - 512);
        assert(buffer.len >= 4096);

        const method = target.method;
        const path = target.path;
        const socket = try fixture.connect();
        defer _ = linux.close(socket);

        var name: [16]u8 = undefined;
        var text: [message_bytes_max]u8 = undefined;

        const bytes = try std.mem.print(
            &text,
            "{s} {s} HTTP/1.1\r\nHost: {s}\r\nContent-Length: {d}\r\nConnection: close\r\n\r\n{s}",
            .{
                std.ascii.upperString(&name, @tagName(method)),
                path,
                fixture.host_text(),
                body.len,
                body,
            },
        );

        return fixture.exchange(socket, bytes, buffer);
    }
};

test "an accepted connection sends without delay and times out a stalled send" {
    var fixture: Fixture = undefined;

    try fixture.init();
    defer fixture.deinit();

    const socket = try fixture.connect();
    defer _ = linux.close(socket);

    var accepted: ?linux.fd_t = null;

    for (&fixture.server.connections) |*connection| {
        if (connection.kind == .request) accepted = connection.socket;
    }

    const server_socket = accepted orelse return error.ConnectionMissing;

    var enabled: u32 = 0;
    var enabled_length: linux.socklen_t = @sizeOf(u32);

    const immediate = linux.getsockopt(
        server_socket,
        linux.IPPROTO.TCP,
        linux.TCP.NODELAY,
        @ptrCast(&enabled),
        &enabled_length,
    );

    try testing.expectEqual(linux.E.SUCCESS, linux.errno(immediate));
    try testing.expect(enabled != 0);

    var timeout: linux.timeval = .{ .sec = 0, .usec = 0 };
    var timeout_length: linux.socklen_t = @sizeOf(linux.timeval);

    const timed = linux.getsockopt(
        server_socket,
        linux.SOL.SOCKET,
        linux.SO.SNDTIMEO,
        @ptrCast(&timeout),
        &timeout_length,
    );

    try testing.expectEqual(linux.E.SUCCESS, linux.errno(timed));
    try testing.expect(timeout.sec > 0);
}

test "the api creates, changes, and reads issues, and the journal replays them" {
    var fixture: Fixture = undefined;

    try fixture.init();
    defer fixture.deinit();

    var buffer: [65536]u8 = undefined;

    const project = "{\"key\":\"WEB\",\"kind\":\"project_create\",\"name\":\"Web App\"}";

    const created = try fixture.request(
        .{ .method = .post, .path = "/api/operations" },
        project,
        &buffer,
    );

    try created.expect("HTTP/1.1 200 OK");
    try created.expect("\"ok\":true");

    const draft = "{\"draft\":{\"blocked_by\":[],\"description\":\"\",\"estimate_minutes\":90," ++
        "\"labels\":[],\"parent\":null,\"priority\":\"high\",\"project\":\"WEB\"," ++
        "\"status\":\"todo\",\"title\":\"Retry failed uploads\"},\"kind\":\"issue_create\"}";

    const issue = try fixture.request(
        .{ .method = .post, .path = "/api/operations" },
        draft,
        &buffer,
    );

    try issue.expect("\"key\":\"WEB-1\"");

    const refused = "{\"draft\":{\"blocked_by\":[],\"description\":\"\"," ++
        "\"estimate_minutes\":null,\"labels\":[],\"parent\":null,\"priority\":\"high\"," ++
        "\"project\":\"WEB\",\"status\":\"todo\",\"title\":\"Delve into retries\"}," ++
        "\"kind\":\"issue_create\"}";

    const problem = try fixture.request(
        .{ .method = .post, .path = "/api/operations" },
        refused,
        &buffer,
    );

    try problem.expect("Title uses the filler \\\"delve\\\"; cut it.");

    const snapshot = try fixture.request(.{ .method = .get, .path = "/api/snapshot" }, "", &buffer);

    try snapshot.expect("\"sequence\":2");
    try snapshot.expect("\"estimate_minutes\":90");

    const detail = try fixture.request(
        .{ .method = .get, .path = "/api/issues/WEB-1" },
        "",
        &buffer,
    );

    try detail.expect("\"kind\":\"created\"");

    const unknown = "{\"kind\":\"nope\"}";

    const malformed = try fixture.request(
        .{ .method = .post, .path = "/api/operations" },
        unknown,
        &buffer,
    );

    try malformed.expect("HTTP/1.1 400 Bad Request");
    try replay_check(&fixture);
}

fn replay_check(fixture: *Fixture) !void {
    assert(fixture.journal.size > 0);
    assert(fixture.tracker.changes.sequence > 0);

    const replica = try testing.allocator.create(Tracker);
    defer testing.allocator.destroy(replica);

    const store = try testing.allocator.create(Store);
    defer testing.allocator.destroy(store);

    const window = try testing.allocator.alloc(u8, journal_module.record_bytes_max);
    defer testing.allocator.free(window);

    const region_buffer = try testing.allocator.alignedAlloc(
        u8,
        .@"16",
        store_module.region_bytes_max,
    );

    defer testing.allocator.free(region_buffer);

    const decoded = try testing.allocator.create(wire.Decoded);
    defer testing.allocator.destroy(decoded);

    replica.init();
    store.init(replica, fixture.journal);

    var reader = fixture.journal.file.reader(testing.io, window);
    var region: json.Region = .init(region_buffer);

    const replay = try store.replay(&reader.interface, &region, decoded);

    try testing.expectEqual(fixture.journal.size, replay.valid_end);
    try testing.expectEqual(@as(u64, 2), replay.records);
    try testing.expectEqual(fixture.tracker.changes.sequence, replica.changes.sequence);
    try testing.expectEqual(fixture.tracker.issues.count(), replica.issues.count());

    replica.invariants_check();
}

test "the server refuses a foreign host and serves the page" {
    var fixture: Fixture = undefined;

    try fixture.init();
    defer fixture.deinit();

    var buffer: [8192]u8 = undefined;

    const page = try fixture.request(.{ .method = .get, .path = "/" }, "", &buffer);

    try page.expect("Content-Security-Policy: default-src 'self'");
    try page.expect("<!doctype html>");

    const socket = try fixture.connect();
    defer _ = linux.close(socket);

    const foreign = "GET /api/snapshot HTTP/1.1\r\nHost: evil.example:4747\r\n\r\n";
    const refused = try fixture.exchange(socket, foreign, &buffer);

    try refused.expect("HTTP/1.1 403 Forbidden");

    const missing = try fixture.request(.{ .method = .get, .path = "/nothing" }, "", &buffer);

    try missing.expect("HTTP/1.1 404 Not Found");
}

test "the change stream sends each change after the cursor" {
    var fixture: Fixture = undefined;

    try fixture.init();
    defer fixture.deinit();

    var buffer: [16384]u8 = undefined;
    var stream_buffer: [16384]u8 = undefined;

    const socket = try fixture.connect();
    defer _ = linux.close(socket);

    var text: [256]u8 = undefined;

    const open = try std.mem.print(
        &text,
        "GET /api/changes?after=0 HTTP/1.1\r\nHost: {s}\r\n\r\n",
        .{fixture.host_text()},
    );

    const head = try fixture.exchange(socket, open, &stream_buffer);

    try head.expect("Content-Type: text/event-stream");
    try head.expect("retry: 2000");

    const project = "{\"key\":\"API\",\"kind\":\"project_create\",\"name\":\"Billing API\"}";

    _ = try fixture.request(.{ .method = .post, .path = "/api/operations" }, project, &buffer);

    const events: Response = .{ .bytes = fixture.receive(socket, &stream_buffer) };

    try events.expect("id: 1\ndata: {\"kind\":\"project_saved\"");
}

test "a stream whose cursor is ahead of the server resets, then streams new changes" {
    var fixture: Fixture = undefined;

    try fixture.init();
    defer fixture.deinit();

    var buffer: [16384]u8 = undefined;
    var stream_buffer: [16384]u8 = undefined;

    const socket = try fixture.connect();
    defer _ = linux.close(socket);

    var text: [256]u8 = undefined;

    const open = try std.mem.print(
        &text,
        "GET /api/changes HTTP/1.1\r\nHost: {s}\r\nLast-Event-ID: 7\r\n\r\n",
        .{fixture.host_text()},
    );

    const head = try fixture.exchange(socket, open, &stream_buffer);

    try head.expect("event: reset\ndata: {}");

    const project = "{\"key\":\"API\",\"kind\":\"project_create\",\"name\":\"Billing API\"}";

    _ = try fixture.request(.{ .method = .post, .path = "/api/operations" }, project, &buffer);

    const events: Response = .{ .bytes = fixture.receive(socket, &stream_buffer) };

    try events.expect("id: 1\ndata: {\"kind\":\"project_saved\"");
}

test "a deleted project streams its deletion and drops its earlier changes from a new stream" {
    var fixture: Fixture = undefined;

    try fixture.init();
    defer fixture.deinit();

    var buffer: [16384]u8 = undefined;

    const project = "{\"key\":\"API\",\"kind\":\"project_create\",\"name\":\"Billing API\"}";

    const draft = "{\"draft\":{\"blocked_by\":[],\"description\":\"\",\"estimate_minutes\":null," ++
        "\"labels\":[],\"parent\":null,\"priority\":\"none\",\"project\":\"API\"," ++
        "\"status\":\"todo\",\"title\":\"Retry failed uploads\"},\"kind\":\"issue_create\"}";

    const deletion = "{\"key\":\"API\",\"kind\":\"project_delete\"}";

    _ = try fixture.request(.{ .method = .post, .path = "/api/operations" }, project, &buffer);
    _ = try fixture.request(.{ .method = .post, .path = "/api/operations" }, draft, &buffer);

    const deleted = try fixture.request(
        .{ .method = .post, .path = "/api/operations" },
        deletion,
        &buffer,
    );

    try deleted.expect("HTTP/1.1 200 OK");
    try deleted.expect("\"ok\":true,\"value\":\"API\"");

    const again = try fixture.request(
        .{ .method = .post, .path = "/api/operations" },
        deletion,
        &buffer,
    );

    try again.expect("Project API does not exist.");

    const socket = try fixture.connect();
    defer _ = linux.close(socket);

    var text: [256]u8 = undefined;
    var stream_buffer: [16384]u8 = undefined;

    const open = try std.mem.print(
        &text,
        "GET /api/changes?after=0 HTTP/1.1\r\nHost: {s}\r\n\r\n",
        .{fixture.host_text()},
    );

    const events = try fixture.exchange(socket, open, &stream_buffer);

    try events.expect("id: 3\ndata: {\"key\":\"API-1\",\"kind\":\"issue_deleted\"");
    try events.expect("id: 4\ndata: {\"key\":\"API\",\"kind\":\"project_deleted\"");
    try testing.expect(std.mem.find(u8, events.bytes, "project_saved") == null);
    try testing.expect(std.mem.find(u8, events.bytes, "issue_saved") == null);

    const snapshot = try fixture.request(.{ .method = .get, .path = "/api/snapshot" }, "", &buffer);

    try testing.expect(std.mem.find(u8, snapshot.bytes, "Billing API") == null);
}

test "the mcp endpoint answers both protocol eras" {
    var fixture: Fixture = undefined;

    try fixture.init();
    defer fixture.deinit();

    var buffer: [65536]u8 = undefined;

    const initialize = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":" ++
        "{\"protocolVersion\":\"2025-06-18\",\"capabilities\":{}," ++
        "\"clientInfo\":{\"name\":\"Claude Code\"}}}";

    const legacy = try fixture.request(.{ .method = .post, .path = "/mcp" }, initialize, &buffer);

    try legacy.expect("Mcp-Session-Id: claude-code.");
    try legacy.expect("\"protocolVersion\":\"2025-06-18\"");

    const list = "{\"jsonrpc\":\"2.0\",\"id\":\"a\",\"method\":\"tools/list\"}";
    const tools = try fixture.request(.{ .method = .post, .path = "/mcp" }, list, &buffer);

    try tools.expect("\"id\":\"a\"");
    try tools.expect("\"name\": \"issue_create\"");
    try mcp_modern_check(&fixture, &buffer);
}

const label_cases = [_]ToolCase{
    .{
        .arguments = "{\"key\":\"WEB\",\"name\":\"Web App\"}",
        .expected = "Created project WEB.",
        .name = "project_create",
    },
    .{
        .arguments = "{\"labels\":[\"parser\"],\"project\":\"WEB\",\"title\":\"Fix the lexer\"}",
        .expected = "Label parser does not exist.",
        .name = "issue_create",
    },
    .{
        .arguments = "{\"name\":\"Parser Bugs\"}",
        .expected = "Label uses lowercase letters, digits, and hyphens, starting with a letter.",
        .name = "label_create",
    },
    .{
        .arguments = "{\"name\":\"parser\"}",
        .expected = "Created label parser.",
        .name = "label_create",
    },
    .{
        .arguments = "{\"name\":\"parser\"}",
        .expected = "Label parser exists.",
        .name = "label_create",
    },
    .{
        .arguments = "{\"labels\":[\"parser\"],\"project\":\"WEB\",\"title\":\"Fix the lexer\"}",
        .expected = "WEB-1 | todo | none | Fix the lexer | labels: parser",
        .name = "issue_create",
    },
    .{
        .arguments = "{\"project\":\"WEB\",\"title\":\"Retry failed uploads\"}",
        .expected = "WEB-2 | todo | none | Retry failed uploads",
        .name = "issue_create",
    },
    .{ .arguments = "{}", .expected = "WEB-2 |", .name = "issues_list" },
    .{
        .arguments = "{\"label\":\"parser\"}",
        .expected = "WEB-1 |",
        .name = "issues_list",
        .unexpected = "WEB-2 |",
    },
    .{
        .arguments = "{\"query\":\"PARS\"}",
        .expected = "WEB-1 |",
        .name = "issues_list",
        .unexpected = "WEB-2 |",
    },
    .{
        .arguments = "{\"label\":\"network\"}",
        .expected = "Label network does not exist.",
        .name = "issues_list",
    },
    .{
        .arguments = "{\"label\":\"Parser Bugs\"}",
        .expected = "Parser Bugs is not a label name.",
        .name = "issues_list",
    },
    .{ .arguments = "{}", .expected = "Labels: parser", .name = "projects_list" },
};

test "the mcp tools create a label and list the issues that carry it" {
    var fixture: Fixture = undefined;

    try fixture.init();
    defer fixture.deinit();

    var buffer: [65536]u8 = undefined;

    for (&label_cases) |*case| try tool_case_check(&fixture, case, &buffer);

    try testing.expectEqual(@as(u32, 1), fixture.tracker.labels.count);
    try testing.expectEqual(@as(u32, 2), fixture.tracker.issues.count());
}

fn tool_case_check(fixture: *Fixture, case: *const ToolCase, buffer: []u8) !void {
    assert(case.name.len > 0);
    assert(case.arguments[0] == '{');
    assert(buffer.len >= 4096);

    var text: [4096]u8 = undefined;

    const body = try std.mem.print(
        &text,
        "{{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\"," ++
            "\"params\":{{\"name\":\"{s}\",\"arguments\":{s}}}}}",
        .{ case.name, case.arguments },
    );

    const response = try fixture.request(.{ .method = .post, .path = "/mcp" }, body, buffer);

    try response.expect(case.expected);

    if (case.unexpected) |needle| try response.expect_not(needle);
}

fn mcp_modern_check(fixture: *Fixture, buffer: []u8) !void {
    assert(buffer.len >= 4096);
    assert(fixture.server.port > 0);

    const socket = try fixture.connect();
    defer _ = linux.close(socket);

    const body = "{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"tools/call\",\"params\":{\"name\":" ++
        "\"project_create\",\"arguments\":{\"key\":\"OPS\",\"name\":\"Operations\"},\"_meta\":" ++
        "{\"io.modelcontextprotocol/protocolVersion\":\"2026-07-28\"," ++
        "\"io.modelcontextprotocol/clientInfo\":{\"name\":\"codex\"}}}}";

    var text: [4096]u8 = undefined;

    const message = try std.mem.print(
        &text,
        "POST /mcp HTTP/1.1\r\nHost: {s}\r\nContent-Length: {d}\r\n" ++
            "MCP-Protocol-Version: 2026-07-28\r\nMcp-Method: tools/call\r\n" ++
            "Mcp-Name: project_create\r\n\r\n{s}",
        .{ fixture.host_text(), body.len, body },
    );

    const answer = try fixture.exchange(socket, message, buffer);

    try answer.expect("Created project OPS.");
    try answer.expect("\"resultType\":\"complete\"");
    try testing.expectEqual(@as(u32, 1), fixture.tracker.projects.count);
}
