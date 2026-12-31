const std = @import("std");
const json = @import("json");
const Actor = @import("actor.zig").Actor;
const api = @import("api.zig");
const http = @import("http.zig");
const IssueKey = @import("key.zig").IssueKey;
const mcp = @import("mcp.zig");
const operation_module = @import("operation.zig");
const store_module = @import("store.zig");
const wire = @import("wire.zig");

const assert = std.debug.assert;
const linux = std.os.linux;
const log = std.log.scoped(.server);

pub const connection_count_max: u32 = 64;

const backlog: u31 = 64;
const event_bytes_max: u32 = 64 * 1024;
const idle_ms_max: u64 = 60_000;
const keepalive_ms: u64 = 15_000;
const output_bytes_max: u32 = 64 * 1024;
const poll_ms: i32 = 1_000;
const requests_per_read_max: u32 = 16;
const send_timeout_seconds: i64 = 5;
const loopback: u32 = 0x7f00_0001;
const port_unprivileged_min: u16 = 1024;
const content_json = "application/json; charset=utf-8";

const policy = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " ++
    "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const Connection = struct {
    socket: linux.fd_t,
    kind: Kind,
    length: u32,
    active_ms: u64,
    cursor: u64,
    input: [http.request_bytes_max]u8,

    const Kind = enum { free, request, stream };
};

pub fn ServerType(comptime Tracker: type, comptime assets: type) type {
    comptime assert(@hasDecl(assets, "files"));
    comptime assert(assets.files.len > 0);

    const Store = store_module.StoreType(Tracker);

    return struct {
        store: *Store,
        io: std.Io,
        listener: linux.fd_t,
        port: u16,
        keepalive_at_ms: u64,
        connections: [connection_count_max]Connection,
        output: [output_bytes_max]u8,
        event: [event_bytes_max]u8,
        region_buffer: [store_module.region_bytes_max]u8 align(16),
        decoded: wire.Decoded,
        text: mcp.Text,

        const Server = @This();

        const Response = struct {
            sink: http.Sink,
            writer: json.Writer,
        };

        pub const InitError = error{ BindFailed, ListenFailed, SocketFailed };

        pub fn init(server: *Server, store: *Store, io: std.Io, port: u16) InitError!void {
            if (port != 0) assert(port >= port_unprivileged_min);
            assert(store.journal.size <= std.math.maxInt(u63));
            assert(connection_count_max > 0);

            server.store = store;
            server.io = io;
            server.keepalive_at_ms = 0;
            server.text.array.count = 0;
            server.decoded.init();

            for (&server.connections) |*connection| {
                connection.socket = -1;
                connection.kind = .free;
            }

            server.listener = try listener_open(port);
            server.port = port_of(server.listener) orelse return error.BindFailed;

            assert(server.listener >= 0);
            assert(server.port > 0);
        }

        pub fn deinit(server: *Server) void {
            assert(server.listener >= 0);
            assert(server.port > 0);

            for (&server.connections) |*connection| {
                if (connection.kind != .free) close(connection);
            }

            _ = linux.close(server.listener);
            server.listener = -1;
        }

        pub fn run(server: *Server) noreturn {
            assert(server.listener >= 0);
            assert(server.port > 0);

            for (0..std.math.maxInt(u64)) |_| server.tick(poll_ms);

            unreachable;
        }

        pub fn tick(server: *Server, timeout_ms: i32) void {
            assert(server.listener >= 0);
            assert(timeout_ms >= 0);

            var descriptors: [1 + connection_count_max]linux.pollfd = undefined;

            descriptors[0] = .{ .fd = server.listener, .events = linux.POLL.IN, .revents = 0 };

            for (&server.connections, descriptors[1..]) |*connection, *descriptor| {
                const socket = if (connection.kind == .free) -1 else connection.socket;

                descriptor.* = .{ .fd = socket, .events = linux.POLL.IN, .revents = 0 };
            }

            const ready = linux.poll(&descriptors, descriptors.len, timeout_ms);

            if (linux.errno(ready) != .SUCCESS) return;

            const now_ms = server.now();

            if (descriptors[0].revents & linux.POLL.IN != 0) server.accept(now_ms);

            for (&server.connections, descriptors[1..]) |*connection, descriptor| {
                if (connection.kind == .free) continue;
                if (descriptor.revents == 0) continue;

                server.service(connection, now_ms);
            }

            server.maintain(now_ms);
        }

        fn now(server: *const Server) u64 {
            assert(server.listener >= 0);

            const milliseconds = std.Io.Clock.real.now(server.io).toMilliseconds();

            assert(milliseconds > 0);

            return @intCast(milliseconds);
        }

        fn accept(server: *Server, now_ms: u64) void {
            assert(server.listener >= 0);
            assert(now_ms > 0);

            const accepted = linux.accept4(server.listener, null, null, linux.SOCK.CLOEXEC);

            if (linux.errno(accepted) != .SUCCESS) return;

            const socket: linux.fd_t = @intCast(accepted);

            if (!socket_configure(socket)) {
                log.warn("refused a connection: its socket options could not be set", .{});

                _ = linux.close(socket);

                return;
            }

            for (&server.connections) |*connection| {
                if (connection.kind != .free) continue;

                connection.socket = socket;
                connection.kind = .request;
                connection.length = 0;
                connection.active_ms = now_ms;
                connection.cursor = 0;

                return;
            }

            log.warn("refused a connection: all {d} slots are busy", .{connection_count_max});

            http.send_all(socket, busy_response, .immediate) catch |err| {
                log.debug("the busy response was not sent: {t}", .{err});
            };

            _ = linux.close(socket);
        }

        fn socket_configure(socket: linux.fd_t) bool {
            assert(socket >= 0);
            assert(send_timeout_seconds > 0);

            const timeout: linux.timeval = .{ .sec = send_timeout_seconds, .usec = 0 };
            const enabled: u32 = 1;

            const timed = linux.setsockopt(
                socket,
                linux.SOL.SOCKET,
                linux.SO.SNDTIMEO,
                @ptrCast(&timeout),
                @sizeOf(linux.timeval),
            );

            if (linux.errno(timed) != .SUCCESS) return false;

            const immediate = linux.setsockopt(
                socket,
                linux.IPPROTO.TCP,
                linux.TCP.NODELAY,
                @ptrCast(&enabled),
                @sizeOf(u32),
            );

            return linux.errno(immediate) == .SUCCESS;
        }

        fn service(server: *Server, connection: *Connection, now_ms: u64) void {
            assert(now_ms > 0);
            assert(connection.kind != .free);
            assert(connection.length <= http.request_bytes_max);

            const unused = connection.input[connection.length..];

            if (unused.len == 0) return server.refuse(connection, .content_too_large, "too large");

            const received = linux.recvfrom(
                connection.socket,
                unused.ptr,
                unused.len,
                linux.MSG.DONTWAIT,
                null,
                null,
            );

            switch (linux.errno(received)) {
                .SUCCESS => {},
                .AGAIN, .INTR => return,
                else => return close(connection),
            }

            if (received == 0) return close(connection);
            if (connection.kind == .stream) return;

            connection.length += @intCast(received);
            connection.active_ms = now_ms;

            for (0..requests_per_read_max) |_| {
                if (connection.kind != .request) return;
                if (!server.request_take(connection, now_ms)) return;
            }
        }

        fn request_take(server: *Server, connection: *Connection, now_ms: u64) bool {
            assert(now_ms > 0);
            assert(connection.kind == .request);
            assert(connection.length <= http.request_bytes_max);

            const bytes = connection.input[0..connection.length];

            const request = http.parse(bytes) catch |err| {
                switch (err) {
                    error.HeadIncomplete => {},
                    error.HeadTooLarge => server.refuse(connection, .headers_too_large, "long"),
                    error.LengthTooLarge => server.refuse(connection, .content_too_large, "long"),
                    else => server.refuse(connection, .bad_request, "malformed request"),
                }

                return false;
            };

            if (request.length() > connection.length) return false;

            server.handle(connection, &request, now_ms);

            if (connection.kind != .request) return false;

            const rest = connection.length - request.length();

            std.mem.copyForwards(
                u8,
                connection.input[0..rest],
                connection.input[request.length()..connection.length],
            );

            connection.length = rest;

            if (request.close) {
                close(connection);

                return false;
            }

            return rest > 0;
        }

        fn handle(
            server: *Server,
            connection: *Connection,
            request: *const http.Request,
            now_ms: u64,
        ) void {
            assert(now_ms > 0);
            assert(connection.kind == .request);
            assert(request.head_length > 0);

            if (!server.is_host_allowed(request.host)) {
                return server.refuse(connection, .forbidden, "host refused");
            }

            if (request.origin) |origin| {
                if (!server.is_origin_allowed(origin)) {
                    return server.refuse(connection, .forbidden, "origin refused");
                }
            }

            const path = request.path;
            const body = request.body(connection.input[0..connection.length]);

            if (std.mem.eql(u8, path, "/mcp")) {
                return server.mcp_route(connection, request, body, now_ms);
            }

            if (std.mem.eql(u8, path, "/api/operations")) {
                return server.operation_route(connection, request, body, now_ms);
            }

            if (request.method != .get) {
                if (request.method != .head) {
                    return server.refuse(connection, .method_not_allowed, "method refused");
                }
            }

            if (std.mem.eql(u8, path, "/api/changes")) {
                return server.stream_begin(connection, request);
            }

            if (std.mem.eql(u8, path, "/api/snapshot")) return server.snapshot_route(connection);

            if (std.mem.startsWith(u8, path, "/api/issues/")) {
                return server.detail_route(connection, path);
            }

            server.asset_route(connection, request);
        }

        fn is_host_allowed(server: *const Server, host: ?[]const u8) bool {
            if (host) |value| assert(value.len <= http.head_bytes_max);
            assert(server.port > 0);

            const value = host orelse return false;
            const colon = std.mem.findScalarLast(u8, value, ':') orelse return false;

            const port = std.fmt.parseInt(u16, value[colon + 1 ..], 10) catch |err| switch (err) {
                error.InvalidCharacter, error.Overflow => return false,
            };

            if (port != server.port) return false;

            const name = value[0..colon];

            if (std.mem.eql(u8, name, "127.0.0.1")) return true;
            return std.mem.eql(u8, name, "localhost");
        }

        fn is_origin_allowed(server: *const Server, origin: []const u8) bool {
            assert(server.port > 0);
            assert(origin.len <= http.head_bytes_max);

            const prefix = "http://";

            if (!std.mem.startsWith(u8, origin, prefix)) return false;
            return server.is_host_allowed(origin[prefix.len..]);
        }

        fn mcp_route(
            server: *Server,
            connection: *Connection,
            request: *const http.Request,
            body: []const u8,
            now_ms: u64,
        ) void {
            assert(now_ms > 0);
            assert(connection.kind == .request);
            assert(body.len <= http.body_bytes_max);

            if (request.method != .post) {
                return server.refuse(
                    connection,
                    .method_not_allowed,
                    "POST is the only method on /mcp",
                );
            }

            var sink: http.Sink = .init(connection.socket, &server.output);
            var region: json.Region = .init(&server.region_buffer);

            mcp.handle(Tracker, &.{
                .store = server.store,
                .io = server.io,
                .request = request,
                .body = body,
                .now_ms = now_ms,
                .region = &region,
                .text = &server.text,
                .sink = &sink,
            }) catch return close(connection);

            server.broadcast();
        }

        fn operation_route(
            server: *Server,
            connection: *Connection,
            request: *const http.Request,
            body: []const u8,
            now_ms: u64,
        ) void {
            assert(now_ms > 0);
            assert(connection.kind == .request);
            assert(body.len <= http.body_bytes_max);

            if (request.method != .post) {
                return server.refuse(connection, .method_not_allowed, "POST only");
            }

            var region: json.Region = .init(&server.region_buffer);

            server.decoded.init();

            wire.operation_decode(&region, body, &server.decoded) catch {
                return server.refuse(
                    connection,
                    .bad_request,
                    "the body is not a docket operation",
                );
            };

            const command: operation_module.Command = .{
                .actor = Actor.self,
                .at_ms = now_ms,
                .operation = server.decoded.operation,
            };

            const commit = server.store.commit(server.io, &command);

            var response: Response = undefined;

            server.json_begin(connection, &response) catch return close(connection);

            const tracker = server.store.tracker;

            api.commit_write(Tracker, tracker, &response.writer, &command, &commit) catch {
                return close(connection);
            };

            server.json_end(connection, &response);
            server.broadcast();
        }

        fn snapshot_route(server: *Server, connection: *Connection) void {
            assert(connection.kind == .request);
            assert(server.store.tracker.changes.sequence < std.math.maxInt(u64));

            var response: Response = undefined;

            server.json_begin(connection, &response) catch return close(connection);

            wire.snapshot_write(
                Tracker,
                server.store.tracker,
                &response.writer,
            ) catch return close(connection);

            server.json_end(connection, &response);
        }

        fn detail_route(server: *Server, connection: *Connection, path: []const u8) void {
            assert(connection.kind == .request);
            assert(std.mem.startsWith(u8, path, "/api/issues/"));

            const text = path["/api/issues/".len..];

            const key = IssueKey.parse(text) orelse return server.refuse(
                connection,
                .not_found,
                "no such issue",
            );

            var response: Response = undefined;

            server.json_begin(connection, &response) catch return close(connection);

            api.detail_write(
                Tracker,
                server.store.tracker,
                &response.writer,
                &key,
            ) catch return close(connection);

            server.json_end(connection, &response);
        }

        fn json_begin(
            server: *Server,
            connection: *Connection,
            response: *Response,
        ) json.Writer.Error!void {
            assert(connection.kind == .request);
            assert(connection.socket >= 0);

            response.sink = .init(connection.socket, &server.output);

            try http.head_write(&response.sink.interface, &.{
                .status = .ok,
                .content_type = content_json,
                .body = .chunked,
                .cache = .none,
                .close = false,
                .extra = &.{},
            });

            try response.sink.chunked_begin();

            response.writer = .init(&response.sink.interface, wire.options_writer);
        }

        fn json_end(server: *Server, connection: *Connection, response: *Response) void {
            assert(connection.kind == .request);
            assert(server.output.len == output_bytes_max);

            response.writer.finish();
            response.sink.finish() catch close(connection);
        }

        fn asset_route(
            server: *Server,
            connection: *Connection,
            request: *const http.Request,
        ) void {
            assert(connection.kind == .request);
            assert(assets.files.len > 0);

            const path = if (std.mem.eql(u8, request.path, "/")) "/index.html" else request.path;

            for (&assets.files) |*file| {
                if (!std.mem.eql(u8, file.path, path)) continue;

                const html = std.mem.endsWith(u8, file.path, ".html");

                const extra = [_]http.Header{.{
                    .name = "Content-Security-Policy",
                    .value = policy,
                }};

                var sink: http.Sink = .init(connection.socket, &server.output);

                http.head_write(&sink.interface, &.{
                    .status = .ok,
                    .content_type = file.content_type,
                    .body = .{ .length = file.bytes.len },
                    .cache = if (file.immutable) .immutable else .revalidate,
                    .close = false,
                    .extra = if (html) &extra else &.{},
                }) catch return close(connection);

                if (request.method != .head) {
                    sink.interface.writeAll(file.bytes) catch return close(connection);
                }

                sink.finish() catch return close(connection);

                return;
            }

            server.refuse(connection, .not_found, "not found");
        }

        fn refuse(
            server: *Server,
            connection: *Connection,
            status: http.Status,
            message: []const u8,
        ) void {
            assert(connection.kind != .free);
            assert(message.len > 0);

            var sink: http.Sink = .init(connection.socket, &server.output);

            const length = message.len + "{\"error\":\"\"}".len;

            http.head_write(&sink.interface, &.{
                .status = status,
                .content_type = content_json,
                .body = .{ .length = length },
                .cache = .none,
                .close = true,
                .extra = if (status == .method_not_allowed) &allow_post else &.{},
            }) catch return close(connection);

            sink.interface.print(
                "{{\"error\":\"{s}\"}}",
                .{message},
            ) catch return close(connection);

            sink.finish() catch |err| {
                log.debug("the refusal was not sent: {t}", .{err});
            };

            close(connection);
        }

        fn stream_begin(
            server: *Server,
            connection: *Connection,
            request: *const http.Request,
        ) void {
            assert(connection.kind == .request);
            assert(connection.socket >= 0);

            const tracker = server.store.tracker;
            const text = request.event_id_last orelse request.query_value("after");

            const cursor = if (text) |value| std.fmt.parseInt(u64, value, 10) catch {
                return server.refuse(connection, .bad_request, "the cursor is not a number");
            } else tracker.changes.sequence;

            var sink: http.Sink = .init(connection.socket, &server.output);

            http.head_write(&sink.interface, &.{
                .status = .ok,
                .content_type = "text/event-stream",
                .body = .stream,
                .cache = .none,
                .close = false,
                .extra = &.{},
            }) catch return close(connection);

            sink.interface.writeAll("retry: 2000\n\n") catch return close(connection);
            sink.finish() catch return close(connection);

            connection.kind = .stream;
            connection.cursor = cursor;
            connection.length = 0;

            server.stream_send(connection);
        }

        fn stream_send(server: *Server, connection: *Connection) void {
            assert(connection.kind == .stream);
            assert(connection.socket >= 0);

            const changes = &server.store.tracker.changes;

            const window = changes.after(connection.cursor) orelse {
                http.send_all(connection.socket, "event: reset\ndata: {}\n\n", .immediate) catch {
                    return close(connection);
                };

                connection.cursor = changes.sequence;

                return;
            };

            for (window.first..window.last + 1) |sequence| {
                const change = changes.get(sequence);

                if (wire.change_is_live(Tracker, server.store.tracker, change)) {
                    const bytes = server.event_render(change);

                    http.send_all(
                        connection.socket,
                        bytes,
                        .immediate,
                    ) catch return close(connection);
                }

                connection.cursor = sequence;
            }

            assert(connection.cursor == changes.sequence);
        }

        fn event_render(server: *Server, change: *const @import("changes.zig").Change) []const u8 {
            assert(change.sequence > 0);
            assert(server.event.len == event_bytes_max);

            var sink: std.Io.Writer = .fixed(&server.event);

            sink.print("id: {d}\ndata: ", .{change.sequence}) catch unreachable;

            var writer: json.Writer = .init(&sink, wire.options_writer);

            wire.change_write(Tracker, server.store.tracker, &writer, change) catch unreachable;
            writer.finish();
            sink.writeAll("\n\n") catch unreachable;

            return sink.buffered();
        }

        fn broadcast(server: *Server) void {
            assert(server.listener >= 0);
            assert(server.store.tracker.changes.sequence < std.math.maxInt(u64));

            for (&server.connections) |*connection| {
                if (connection.kind == .stream) server.stream_send(connection);
            }
        }

        fn maintain(server: *Server, now_ms: u64) void {
            assert(now_ms > 0);
            assert(server.listener >= 0);

            const keepalive = now_ms >= server.keepalive_at_ms;

            if (keepalive) server.keepalive_at_ms = now_ms + keepalive_ms;

            for (&server.connections) |*connection| {
                switch (connection.kind) {
                    .free => {},
                    .request => {
                        if (connection.active_ms + idle_ms_max < now_ms) close(connection);
                    },
                    .stream => {
                        if (keepalive) {
                            http.send_all(connection.socket, ": keepalive\n\n", .immediate) catch {
                                close(connection);
                            };
                        }
                    },
                }
            }
        }
    };
}

const allow_post = [_]http.Header{.{ .name = "Allow", .value = "POST" }};

const busy_response = "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n" ++
    "Connection: close\r\n\r\n";

fn close(connection: *Connection) void {
    assert(connection.kind != .free);
    assert(connection.socket >= 0);

    _ = linux.close(connection.socket);
    connection.socket = -1;
    connection.kind = .free;
    connection.length = 0;
}

fn listener_open(port: u16) error{ BindFailed, ListenFailed, SocketFailed }!linux.fd_t {
    if (port != 0) assert(port >= port_unprivileged_min);
    assert(backlog > 0);
    const created = linux.socket(linux.AF.INET, linux.SOCK.STREAM | linux.SOCK.CLOEXEC, 0);

    if (linux.errno(created) != .SUCCESS) return error.SocketFailed;

    const socket: linux.fd_t = @intCast(created);
    errdefer _ = linux.close(socket);

    const enabled: i32 = 1;

    _ = linux.setsockopt(
        socket,
        linux.SOL.SOCKET,
        linux.SO.REUSEADDR,
        @ptrCast(&enabled),
        @sizeOf(i32),
    );

    const address: linux.sockaddr.in = .{
        .port = std.mem.nativeToBig(u16, port),
        .addr = std.mem.nativeToBig(u32, loopback),
    };

    const bound = linux.bind(socket, @ptrCast(&address), @sizeOf(linux.sockaddr.in));

    if (linux.errno(bound) != .SUCCESS) return error.BindFailed;
    if (linux.errno(linux.listen(socket, backlog)) != .SUCCESS) return error.ListenFailed;

    return socket;
}

fn port_of(socket: linux.fd_t) ?u16 {
    assert(socket >= 0);

    var address: linux.sockaddr.in = undefined;
    var length: linux.socklen_t = @sizeOf(linux.sockaddr.in);

    const result = linux.getsockname(socket, @ptrCast(&address), &length);

    if (linux.errno(result) != .SUCCESS) return null;

    const port = std.mem.bigToNative(u16, address.port);

    assert(length == @sizeOf(linux.sockaddr.in));

    return port;
}
