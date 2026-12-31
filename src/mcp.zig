const std = @import("std");
const json = @import("json");
const Actor = @import("actor.zig").Actor;
const http = @import("http.zig");
const store_module = @import("store.zig");
const tools = @import("mcp/tools.zig");

const assert = std.debug.assert;
const Raw = json.Raw;

pub const Text = tools.Text;
pub const version_modern = "2026-07-28";
pub const versions_legacy = [_][]const u8{ "2025-11-25", "2025-06-18", "2025-03-26" };

const version_default = "2025-03-26";
const server_name = "docket";
const server_version = "0.1.0";
const session_random_bytes: u32 = 16;
const id_unknown: ?[]const u8 = null;
const server_information = "{\"io.modelcontextprotocol/serverInfo\":" ++ server_identity ++ "}";

const server_identity = "{\"name\":\"" ++ server_name ++ "\",\"version\":\"" ++
    server_version ++ "\"}";

const instructions =
    "docket tracks issues for one person and their agents. Issue keys look like WEB-12. " ++
    "Write short, plain text: a title is one line of at most 72 characters with no " ++
    "trailing period, and text with filler words, emoji, em or en dashes, or headings or " ++
    "bold outside code is refused with a message that says what to change. Give an issue a " ++
    "label for its topic: every project shares one set of labels, so reuse one that " ++
    "projects_list shows before you add another with label_create. Agents cannot delete " ++
    "issues; set the status to canceled instead.";

const Code = enum(i32) {
    header_mismatch = -32020,
    version_unsupported = -32022,
    parse_error = -32700,
    request_invalid = -32600,
    method_missing = -32601,
    parameters_invalid = -32602,
};

const Envelope = struct {
    id: ?Raw = null,
    jsonrpc: []const u8,
    method: []const u8,
    parameters: ?Raw = null,

    pub const json = .{ .parameters = "params" };
};

const ClientInformation = struct {
    name: []const u8,
};

const Meta = struct {
    client_information: ?ClientInformation = null,
    protocol_version: ?[]const u8 = null,

    pub const json = .{
        .client_information = "io.modelcontextprotocol/clientInfo",
        .protocol_version = "io.modelcontextprotocol/protocolVersion",
    };
};

const Parameters = struct {
    arguments: ?Raw = null,
    client_information: ?ClientInformation = null,
    meta: ?Meta = null,
    name: ?[]const u8 = null,
    protocol_version: ?[]const u8 = null,

    pub const json = .{
        .client_information = "clientInfo",
        .meta = "_meta",
        .protocol_version = "protocolVersion",
    };
};

const Era = enum { legacy, modern };

const Call = struct {
    actor: Actor,
    era: Era,
    id: ?[]const u8,
    method: []const u8,
    parameters: Parameters,
    version: []const u8,
};

const options_lenient: json.DecodeOptions = .{ .diagnostic = null, .unknown_members = .ignored };

pub fn ContextType(comptime Tracker: type) type {
    comptime assert(@hasDecl(Tracker, "Issues"));
    comptime assert(Tracker.Issues.capacity_max > 0);

    return struct {
        store: *store_module.StoreType(Tracker),
        io: std.Io,
        request: *const http.Request,
        body: []const u8,
        now_ms: u64,
        region: *json.Region,
        text: *Text,
        sink: *http.Sink,
    };
}

pub fn handle(comptime Tracker: type, context: *const ContextType(Tracker)) json.Writer.Error!void {
    assert(context.body.len <= http.body_bytes_max);
    assert(context.now_ms > 0);

    context.region.reset();

    var envelope: Envelope = undefined;

    json.decode(Envelope, context.region, context.body, &envelope, options_lenient) catch {
        return error_write(context.sink, .bad_request, id_unknown, .parse_error, "Parse error");
    };

    if (!std.mem.eql(u8, envelope.jsonrpc, "2.0")) {
        return error_write(
            context.sink,
            .bad_request,
            id_unknown,
            .request_invalid,
            "Invalid request",
        );
    }

    var parameters: Parameters = .{};

    if (envelope.parameters) |raw| {
        json.decode(Parameters, context.region, raw.text, &parameters, options_lenient) catch {
            return error_write(
                context.sink,
                .bad_request,
                id_unknown,
                .request_invalid,
                "Invalid params",
            );
        };
    }

    const id: ?[]const u8 = if (envelope.id) |raw| raw.text else null;

    if (std.mem.eql(u8, envelope.method, "initialize")) {
        return initialize_write(context.sink, id, &parameters, context.io);
    }

    const call = call_of(context.request, &envelope, &parameters, id) catch |err| {
        return call_refuse(context.sink, context.request, &parameters, id, err);
    };

    if (call.id == null) return notification_write(context.sink);
    return dispatch(Tracker, context, &call);
}

const CallError = error{ HeaderMismatch, VersionUnsupported };

fn call_of(
    request: *const http.Request,
    envelope: *const Envelope,
    parameters: *const Parameters,
    id: ?[]const u8,
) CallError!Call {
    if (id) |text| assert(text.len > 0);
    assert(envelope.method.len > 0);
    assert(request.head_length > 0);

    const meta = parameters.meta orelse Meta{};

    if (meta.protocol_version) |version| {
        const header = request.mcp_protocol_version orelse return error.HeaderMismatch;

        if (!std.mem.eql(u8, header, version)) return error.HeaderMismatch;
        if (!std.mem.eql(u8, version, version_modern)) return error.VersionUnsupported;

        const method = request.mcp_method orelse return error.HeaderMismatch;

        if (!std.mem.eql(u8, method, envelope.method)) return error.HeaderMismatch;

        if (std.mem.eql(u8, envelope.method, "tools/call")) try name_header_check(
            request,
            parameters,
        );

        const client = meta.client_information orelse ClientInformation{ .name = "" };

        return .{
            .actor = Actor.normalize(client.name),
            .era = .modern,
            .id = id,
            .method = envelope.method,
            .parameters = parameters.*,
            .version = version,
        };
    }

    const version = request.mcp_protocol_version orelse version_default;

    if (!is_legacy(version)) return error.VersionUnsupported;

    return .{
        .actor = actor_of_session(request.mcp_session_id),
        .era = .legacy,
        .id = id,
        .method = envelope.method,
        .parameters = parameters.*,
        .version = version,
    };
}

fn name_header_check(request: *const http.Request, parameters: *const Parameters) CallError!void {
    assert(request.head_length > 0);
    assert(std.mem.eql(u8, request.mcp_method.?, "tools/call"));

    const header = request.mcp_name orelse return error.HeaderMismatch;
    const name = parameters.name orelse return error.HeaderMismatch;

    var decoded: [256]u8 = undefined;

    const value = try sentinel_decode(header, &decoded);

    if (!std.mem.eql(u8, value, name)) return error.HeaderMismatch;
}

fn sentinel_decode(header: []const u8, buffer: *[256]u8) error{HeaderMismatch}![]const u8 {
    assert(header.len <= http.head_bytes_max);
    assert(buffer.len == 256);

    const prefix = "=?base64?";
    const suffix = "?=";

    if (!std.mem.startsWith(u8, header, prefix)) return header;
    if (!std.mem.endsWith(u8, header, suffix)) return header;
    if (header.len < prefix.len + suffix.len) return error.HeaderMismatch;

    const encoded = header[prefix.len .. header.len - suffix.len];
    const decoder = std.base64.standard.Decoder;
    const size = decoder.calcSizeForSlice(encoded) catch return error.HeaderMismatch;

    if (size > buffer.len) return error.HeaderMismatch;

    decoder.decode(buffer[0..size], encoded) catch return error.HeaderMismatch;

    return buffer[0..size];
}

fn is_legacy(version: []const u8) bool {
    assert(version.len <= http.head_bytes_max);
    assert(versions_legacy.len > 0);

    for (versions_legacy) |candidate| {
        if (std.mem.eql(u8, candidate, version)) return true;
    }

    return false;
}

fn actor_of_session(session: ?[]const u8) Actor {
    if (session) |text| assert(text.len <= http.head_bytes_max);
    const text = session orelse return Actor.agent;
    const dot = std.mem.findScalar(u8, text, '.') orelse return Actor.agent;
    const actor = Actor.parse(text[0..dot]) orelse Actor.agent;

    assert(actor.length > 0);

    return actor;
}

fn call_refuse(
    sink: *http.Sink,
    request: *const http.Request,
    parameters: *const Parameters,
    id: ?[]const u8,
    err: CallError,
) json.Writer.Error!void {
    if (id) |text| assert(text.len > 0);
    assert(request.head_length > 0);
    assert(sink.framing == .plain);

    switch (err) {
        error.HeaderMismatch => {
            return error_write(sink, .bad_request, id, .header_mismatch, "Header mismatch");
        },
        error.VersionUnsupported => {
            const meta = parameters.meta orelse Meta{};
            const requested = meta.protocol_version orelse request.mcp_protocol_version orelse "";

            return version_refuse_write(sink, id, requested);
        },
    }
}

fn dispatch(
    comptime Tracker: type,
    context: *const ContextType(Tracker),
    call: *const Call,
) json.Writer.Error!void {
    assert(call.id != null);
    assert(call.method.len > 0);

    const method = call.method;

    if (std.mem.eql(u8, method, "ping")) return result_write(context.sink, call, .empty);
    if (std.mem.eql(u8, method, "tools/list")) return result_write(context.sink, call, .tools);

    if (std.mem.eql(u8, method, "server/discover")) {
        if (call.era == .modern) return result_write(context.sink, call, .discover);
    }

    if (!std.mem.eql(u8, method, "tools/call")) {
        const status: http.Status = if (call.era == .modern) .not_found else .ok;
        return error_write(context.sink, status, call.id, .method_missing, "Method not found");
    }

    const name = call.parameters.name orelse {
        return error_write(
            context.sink,
            .ok,
            call.id,
            .parameters_invalid,
            "The tool name is missing",
        );
    };

    const tool = tools.Tool.of(name) orelse {
        return error_write(context.sink, .ok, call.id, .parameters_invalid, "Unknown tool");
    };

    const arguments = if (call.parameters.arguments) |raw| raw.text else "{}";

    const outcome = tools.run(Tracker, &.{
        .actor = call.actor,
        .arguments = arguments,
        .io = context.io,
        .now_ms = context.now_ms,
        .region = context.region,
        .store = context.store,
        .text = context.text,
        .tool = tool,
    });

    return call_result_write(context.sink, call, context.text.slice(), outcome == .refused);
}

const Result = enum { discover, empty, tools };

fn result_write(sink: *http.Sink, call: *const Call, result: Result) json.Writer.Error!void {
    assert(call.id != null);
    assert(sink.framing == .plain);

    var writer = try envelope_begin(sink, .ok, call.id, &.{});

    try writer.key("result");
    try writer.object_begin();

    switch (result) {
        .discover => {
            try writer.key("capabilities");
            try writer.raw("{\"tools\":{}}");
            try writer.key("instructions");
            try writer.string(instructions);
            try writer.key("supportedVersions");
            try writer.array_begin();
            try writer.string(version_modern);

            for (versions_legacy) |version| try writer.string(version);

            try writer.array_end();
        },
        .empty => {},
        .tools => {
            try writer.key("tools");
            try writer.raw(tools.definitions);
        },
    }

    try modern_close(&writer, call, result != .empty);
    try writer.object_end();

    return envelope_end(sink, &writer);
}

fn call_result_write(
    sink: *http.Sink,
    call: *const Call,
    text: []const u8,
    is_error: bool,
) json.Writer.Error!void {
    assert(call.id != null);
    assert(text.len > 0);

    var writer = try envelope_begin(sink, .ok, call.id, &.{});

    try writer.key("result");
    try writer.object_begin();
    try writer.key("content");
    try writer.array_begin();
    try writer.object_begin();
    try writer.key("text");
    try writer.string(text);
    try writer.key("type");
    try writer.string("text");
    try writer.object_end();
    try writer.array_end();
    try writer.key("isError");
    try writer.boolean(is_error);
    try modern_close(&writer, call, false);
    try writer.object_end();

    return envelope_end(sink, &writer);
}

fn modern_close(writer: *json.Writer, call: *const Call, cacheable: bool) json.Writer.Error!void {
    assert(!writer.done);
    assert(call.method.len > 0);

    if (call.era == .legacy) return;

    try writer.key("_meta");
    try writer.raw(server_information);

    if (cacheable) {
        try writer.key("cacheScope");
        try writer.string("private");
    }

    try writer.key("resultType");
    try writer.string("complete");

    if (cacheable) {
        try writer.key("ttlMs");
        try writer.unsigned(60_000);
    }
}

fn initialize_write(
    sink: *http.Sink,
    id: ?[]const u8,
    parameters: *const Parameters,
    io: std.Io,
) json.Writer.Error!void {
    if (id) |text| assert(text.len > 0);
    assert(sink.framing == .plain);

    if (id == null) {
        return error_write(sink, .bad_request, id_unknown, .request_invalid, "Invalid request");
    }

    const client = parameters.client_information orelse ClientInformation{ .name = "" };
    const actor = Actor.normalize(client.name);

    var random: [session_random_bytes]u8 = undefined;
    var session: [64]u8 = undefined;

    io.random(&random);

    const session_text = std.mem.print(
        &session,
        "{s}.{x}",
        .{ actor.slice(), &random },
    ) catch unreachable;

    const extra = [_]http.Header{.{ .name = "Mcp-Session-Id", .value = session_text }};

    var writer = try envelope_begin(sink, .ok, id, &extra);

    const requested = parameters.protocol_version orelse versions_legacy[0];
    const version = if (is_legacy(requested)) requested else versions_legacy[0];

    try writer.key("result");
    try writer.object_begin();
    try writer.key("protocolVersion");
    try writer.string(version);
    try writer.key("capabilities");
    try writer.raw("{\"tools\":{\"listChanged\":false}}");
    try writer.key("instructions");
    try writer.string(instructions);
    try writer.key("serverInfo");
    try writer.raw(server_identity);
    try writer.object_end();

    return envelope_end(sink, &writer);
}

fn notification_write(sink: *http.Sink) json.Writer.Error!void {
    assert(sink.framing == .plain);
    assert(sink.socket >= 0);

    try http.head_write(&sink.interface, &.{
        .status = .accepted,
        .content_type = "application/json",
        .body = .{ .length = 0 },
        .cache = .none,
        .close = false,
        .extra = &.{},
    });

    try sink.finish();
}

fn version_refuse_write(
    sink: *http.Sink,
    id: ?[]const u8,
    requested: []const u8,
) json.Writer.Error!void {
    if (id) |text| assert(text.len > 0);
    assert(sink.framing == .plain);
    assert(requested.len <= http.head_bytes_max);

    var writer = try envelope_begin(sink, .bad_request, id, &.{});

    try writer.key("error");
    try writer.object_begin();
    try writer.key("code");
    try writer.integer(@backingInt(Code.version_unsupported));
    try writer.key("data");
    try writer.object_begin();
    try writer.key("requested");
    try writer.string(requested);
    try writer.key("supported");
    try writer.array_begin();
    try writer.string(version_modern);

    for (versions_legacy) |version| try writer.string(version);

    try writer.array_end();
    try writer.object_end();
    try writer.key("message");
    try writer.string("Unsupported protocol version");
    try writer.object_end();

    return envelope_end(sink, &writer);
}

fn error_write(
    sink: *http.Sink,
    status: http.Status,
    id: ?[]const u8,
    code: Code,
    message: []const u8,
) json.Writer.Error!void {
    if (id) |text| assert(text.len > 0);
    assert(message.len > 0);
    assert(sink.framing == .plain);

    var writer = try envelope_begin(sink, status, id, &.{});

    try writer.key("error");
    try writer.object_begin();
    try writer.key("code");
    try writer.integer(@backingInt(code));
    try writer.key("message");
    try writer.string(message);
    try writer.object_end();

    return envelope_end(sink, &writer);
}

fn envelope_begin(
    sink: *http.Sink,
    status: http.Status,
    id: ?[]const u8,
    extra: []const http.Header,
) json.Writer.Error!json.Writer {
    if (id) |text| assert(text.len > 0);
    assert(sink.framing == .plain);
    assert(extra.len <= 2);

    try http.head_write(&sink.interface, &.{
        .status = status,
        .content_type = "application/json",
        .body = .chunked,
        .cache = .none,
        .close = false,
        .extra = extra,
    });

    try sink.chunked_begin();

    var writer: json.Writer = .init(&sink.interface, @import("wire.zig").options_writer);

    writer.object_begin() catch return error.WriteFailed;
    try writer.key("id");

    if (id) |text| {
        writer.raw(text) catch return error.WriteFailed;
    } else {
        try writer.null_value();
    }

    try writer.key("jsonrpc");
    try writer.string("2.0");

    return writer;
}

fn envelope_end(sink: *http.Sink, writer: *json.Writer) json.Writer.Error!void {
    assert(sink.framing == .chunked);
    assert(!writer.done);

    try writer.object_end();
    writer.finish();

    return sink.finish();
}
