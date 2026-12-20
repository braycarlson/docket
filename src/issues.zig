const std = @import("std");
const bounded = @import("bounded");
const Issue = @import("issue.zig").Issue;
const IssueKey = @import("key.zig").IssueKey;

const assert = std.debug.assert;
const Slot = Issue.Slot;

pub fn IssuesType(comptime capacity: u32) type {
    comptime assert(capacity > 0);
    comptime assert(capacity < std.math.maxInt(u16));

    return struct {
        slots: [capacity]Issue,
        live: Live,
        order: Order,
        index: Index,

        const Issues = @This();
        const Index = bounded.MapType(Slot, capacity);
        const Live = std.StaticBitSet(capacity);
        const Order = bounded.ArrayType(Slot, capacity);

        pub const capacity_max: u32 = capacity;

        pub fn init(issues: *Issues) void {
            issues.live = .empty;
            issues.order.count = 0;
            issues.index.init(.{ .seed = 0 });

            assert(issues.count() == 0);
            assert(issues.live.count() == 0);
        }

        pub fn count(issues: *const Issues) u32 {
            assert(issues.order.count <= capacity);
            assert(issues.order.count == issues.index.count);

            return issues.order.count;
        }

        pub fn full(issues: *const Issues) bool {
            assert(issues.order.count <= capacity);

            return issues.order.count == capacity;
        }

        pub fn find(issues: *const Issues, key: *const IssueKey) ?Slot {
            assert(key.length > 0);
            assert(issues.order.count <= capacity);

            const slot = issues.index.get(key.slice()) orelse return null;

            assert(issues.is_live(slot));
            assert(issues.get(slot).key.eql(key.slice()));

            return slot;
        }

        pub fn get(issues: *const Issues, slot: Slot) *const Issue {
            assert(@backingInt(slot) < capacity);
            assert(issues.live.isSet(@backingInt(slot)));

            return &issues.slots[@backingInt(slot)];
        }

        pub fn get_mutable(issues: *Issues, slot: Slot) *Issue {
            assert(@backingInt(slot) < capacity);
            assert(issues.live.isSet(@backingInt(slot)));

            return &issues.slots[@backingInt(slot)];
        }

        pub fn is_live(issues: *const Issues, slot: Slot) bool {
            assert(@backingInt(slot) < capacity);
            assert(issues.order.count <= capacity);

            return issues.live.isSet(@backingInt(slot));
        }

        pub fn claim(issues: *Issues, key: *const IssueKey) Slot {
            assert(!issues.full());
            assert(issues.find(key) == null);

            var free = issues.live;

            free.toggleAll();

            const position = free.findFirstSet() orelse unreachable;
            const slot: Slot = @fromBackingInt(@as(u16, @intCast(position)));

            issues.slots[position].key = key.*;
            issues.live.set(position);
            issues.order.push_slot_assume_capacity().* = slot;
            issues.index.set(issues.slots[position].key.slice(), slot) catch unreachable;

            assert(issues.find(key) == slot);
            assert(issues.live.count() == issues.order.count);

            return slot;
        }

        pub fn remove(issues: *Issues, slot: Slot) void {
            assert(issues.is_live(slot));
            assert(issues.order.count > 0);

            const removed = issues.index.remove(issues.get(slot).key.slice());
            const order = issues.order.slice_mutable();
            const position = std.mem.findScalar(Slot, order, slot) orelse unreachable;

            std.mem.copyForwards(Slot, order[position .. order.len - 1], order[position + 1 ..]);
            issues.order.truncate(issues.order.count - 1);
            issues.live.unset(@backingInt(slot));

            assert(removed);
            assert(issues.live.count() == issues.order.count);
        }

        pub fn slice(issues: *const Issues) []const Slot {
            assert(issues.order.count <= capacity);
            assert(issues.live.count() == issues.order.count);

            return issues.order.slice();
        }
    };
}
