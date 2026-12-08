const std = @import("std");
const bounded = @import("bounded");
const limits = @import("limits.zig");
const ProjectKey = @import("key.zig").ProjectKey;

const assert = std.debug.assert;

pub const Project = struct {
    created_ms: u64,
    key: ProjectKey,
    name: Name,
    number_next: u32,

    pub const Name = bounded.BufferType(limits.project_name_bytes_max);

    pub fn is_number_left(project: *const Project) bool {
        assert(project.number_next >= 1);
        assert(project.number_next <= limits.issue_number_max + 1);

        return project.number_next <= limits.issue_number_max;
    }
};

test "a project runs out of numbers after the last one" {
    var project: Project = .{
        .created_ms = 0,
        .key = ProjectKey.parse("WEB") orelse return error.KeyMissing,
        .name = .empty,
        .number_next = limits.issue_number_max,
    };

    try std.testing.expect(project.is_number_left());

    project.number_next += 1;

    try std.testing.expect(!project.is_number_left());
}
