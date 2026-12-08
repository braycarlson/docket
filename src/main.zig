const std = @import("std");
const assets = @import("assets");
const json = @import("json");
const journal_module = @import("journal.zig");
const server_module = @import("server.zig");
const store_module = @import("store.zig");
const tracker_module = @import("tracker.zig");
const wire = @import("wire.zig");

const assert = std.debug.assert;
const linux = std.os.linux;
const log = std.log.scoped(.docket);
const Journal = journal_module.Journal;
const Tracker = tracker_module.TrackerType(.production);
const Store = store_module.StoreType(Tracker);
const Server = server_module.ServerType(Tracker, assets);

const Program = struct {
    tracker: Tracker,
    journal: Journal,
    store: Store,
    server: Server,
    window: [journal_module.record_bytes_max]u8,
    region: [store_module.region_bytes_max]u8 align(16),
    decoded: wire.Decoded,
    path: [path_bytes_max]u8,
};

const Settings = struct {
    directory: []const u8,
    port: u16,
};

const exit_failure: u8 = 1;
const journal_name = "docket.journal";
const page_bytes_min: u32 = 4096;
const path_bytes_max: u32 = 4096;
const port_default: u16 = 4747;

pub fn main(init: std.process.Init.Minimal) u8 {
    assert(init.args.vector.len > 0);
    assert(init.environ.block.slice.len < std.math.maxInt(u32));

    const program = program_reserve() orelse return exit_failure;

    var threaded: std.Io.Threaded = .init_single_threaded;

    const io = threaded.io();
    const settings = settings_read(init.environ, &program.path) orelse return exit_failure;

    start(program, io, &settings) catch |err| {
        log.err("{s}", .{failure_message(err)});

        return exit_failure;
    };

    program.server.run();
}

fn program_reserve() ?*Program {
    assert(@sizeOf(Program) > store_module.region_bytes_max);
    assert(@alignOf(Program) <= page_bytes_min);

    const address = linux.mmap(
        null,
        @sizeOf(Program),
        .{ .READ = true, .WRITE = true },
        .{ .TYPE = .PRIVATE, .ANONYMOUS = true },
        -1,
        0,
    );

    if (linux.errno(address) != .SUCCESS) {
        log.err("could not reserve {d} MiB of memory for the tracker", .{@sizeOf(Program) >> 20});

        return null;
    }

    return @ptrFromInt(address);
}

const StartError = error{
    DirectoryUnavailable,
    JournalCorrupt,
    JournalUnreadable,
    Locked,
    ReadFailed,
    SyncFailed,
    TruncateFailed,
} || Journal.OpenError || Server.InitError;

fn start(program: *Program, io: std.Io, settings: *const Settings) StartError!void {
    assert(settings.directory.len > 0);
    assert(settings.directory[0] == '/');

    const cwd = std.Io.Dir.cwd();

    cwd.createDirPath(io, settings.directory) catch return error.DirectoryUnavailable;

    const options: std.Io.Dir.OpenOptions = .{
        .access_sub_paths = true,
        .follow_symlinks = true,
        .iterate = false,
    };

    const directory = cwd.openDir(io, settings.directory, options) catch {
        return error.DirectoryUnavailable;
    };

    defer directory.close(io);

    try program.journal.open(io, directory, journal_name);

    program.tracker.init();
    program.store.init(&program.tracker, &program.journal);

    var region: json.Region = .init(&program.region);

    const recovery = try program.store.recover(io, &program.window, &region, &program.decoded);

    if (recovery.dropped_bytes > 0) {
        log.warn("dropped {d} bytes of an unfinished record at the end of the journal", .{
            recovery.dropped_bytes,
        });
    }

    try program.server.init(&program.store, io, settings.port);

    log.info("serving http://127.0.0.1:{d} from {s} ({d} records, {d} issues)", .{
        program.server.port,
        settings.directory,
        recovery.records,
        program.tracker.issues.count(),
    });
}

fn settings_read(environ: std.process.Environ, buffer: *[path_bytes_max]u8) ?Settings {
    assert(environ.block.slice.len < std.math.maxInt(u32));
    assert(buffer.len == path_bytes_max);

    var port = port_default;

    if (variable(environ, "DOCKET_PORT")) |text| {
        port = std.fmt.parseInt(u16, text, 10) catch {
            log.err("DOCKET_PORT is not a port number: {s}", .{text});

            return null;
        };

        if (port != 0) {
            if (port < 1024) {
                log.err("DOCKET_PORT is a privileged port: {s}", .{text});

                return null;
            }
        }
    }

    if (variable(environ, "DOCKET_DATA")) |directory| {
        if (directory[0] != '/') {
            log.err("DOCKET_DATA is not an absolute path: {s}", .{directory});

            return null;
        }

        return .{ .directory = directory, .port = port };
    }

    const base = if (variable(environ, "XDG_DATA_HOME")) |data| data else null;
    const home = variable(environ, "HOME");

    const directory = if (base) |data|
        std.mem.print(buffer, "{s}/docket", .{data})
    else if (home) |path|
        std.mem.print(buffer, "{s}/.local/share/docket", .{path})
    else {
        log.err("neither DOCKET_DATA, XDG_DATA_HOME, nor HOME is set", .{});

        return null;
    };

    const path = directory catch {
        log.err("the data directory path is longer than {d} bytes", .{path_bytes_max});

        return null;
    };

    if (path[0] != '/') {
        log.err("the data directory is not an absolute path: {s}", .{path});

        return null;
    }

    return .{ .directory = path, .port = port };
}

fn variable(environ: std.process.Environ, name: []const u8) ?[]const u8 {
    assert(environ.block.slice.len < std.math.maxInt(u32));
    assert(name.len > 0);
    assert(std.mem.findScalar(u8, name, '=') == null);

    const value = std.process.Environ.getPosix(environ, name) orelse return null;

    if (value.len == 0) return null;
    return value;
}

fn failure_message(err: StartError) []const u8 {
    const message = switch (err) {
        error.BindFailed => "could not listen on the port; is another docket running?",
        error.DirectoryUnavailable => "could not create or open the data directory",
        error.JournalCorrupt => "a journal record is damaged and valid records follow it",
        error.JournalUnreadable => "a journal record passed its checksum but is not a command",
        error.ListenFailed, error.SocketFailed => "could not open the listening socket",
        error.Locked => "another docket holds the journal lock",
        error.ReadFailed => "could not read the journal",
        error.SyncFailed => "could not sync the data directory",
        error.TruncateFailed => "could not drop the unfinished record at the end of the journal",
        else => "could not open the journal",
    };

    assert(message.len > 0);
    assert(std.ascii.isLower(message[0]));

    return message;
}
