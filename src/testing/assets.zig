pub const File = struct {
    bytes: []const u8,
    content_type: []const u8,
    immutable: bool,
    path: []const u8,
};

pub const files = [_]File{
    .{
        .bytes = "<!doctype html><title>docket</title>",
        .content_type = "text/html; charset=utf-8",
        .immutable = false,
        .path = "/index.html",
    },
    .{
        .bytes = "console.log(1)",
        .content_type = "text/javascript; charset=utf-8",
        .immutable = true,
        .path = "/assets/index-0123.js",
    },
};
