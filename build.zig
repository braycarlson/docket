const std = @import("std");
const celeste = @import("celeste_zig");

const assert = std.debug.assert;

const Context = struct {
    bounded: *std.Build.Module,
    builder: *std.Build,
    filters: []const []const u8,
    json: *std.Build.Module,
    optimize: std.lang.Optimize,
    steps: Steps,
    target: std.Build.ResolvedTarget,
};

const Steps = struct {
    check: *std.Build.Step,
    continuous_integration: *std.Build.Step,
    fuzz: *std.Build.Step,
    fuzz_build: *std.Build.Step,
    fuzz_smoke: *std.Build.Step,
    lint: *std.Build.Step,
    run: *std.Build.Step,
    test_all: *std.Build.Step,
    test_format: *std.Build.Step,
    test_unit: *std.Build.Step,
    test_web: *std.Build.Step,
    tidy_fix: *std.Build.Step,
    web: *std.Build.Step,
};

const format_paths = [_][]const u8{ "build.zig", "src", "tools" };
const lint_paths = [_][]const u8{ "build.zig", "src", "tools" };

comptime {
    assert(format_paths.len == 3);
    assert(lint_paths.len == format_paths.len);
}

pub fn build(builder: *std.Build) void {
    assert(builder.graph.host.result.ptrBitWidth() == 64);

    const filters = builder.option(
        []const []const u8,
        "test-filter",
        "Skip tests that do not match any filter",
    ) orelse &.{};

    const context = Context{
        .bounded = builder.dependency("bounded", .{}).module("bounded"),
        .builder = builder,
        .filters = filters,
        .json = builder.dependency("json", .{}).module("json"),
        .optimize = builder.standardOptimizeOption(.{ .preferred_optimize_mode = .safe }),
        .steps = steps_declare(builder),
        .target = builder.standardTargetOptions(.{ .whitelist = null, .default_target = .{} }),
    };

    assert(context.target.result.os.tag == .linux);

    const executable = main_add(&context);

    check_add(&context, executable);
    format_add(&context);
    fuzz_add(&context);
    lint_add(&context);
    simulation_add(&context);
    tidy_fix_add(&context);
    unit_tests_add(&context);
    web_add(&context, executable);

    context.steps.continuous_integration.dependOn(context.steps.check);
    context.steps.continuous_integration.dependOn(context.steps.fuzz_smoke);
    context.steps.continuous_integration.dependOn(context.steps.lint);
    context.steps.continuous_integration.dependOn(context.steps.test_all);
}

fn steps_declare(builder: *std.Build) Steps {
    assert(builder.graph.host.result.ptrBitWidth() == 64);

    const result = Steps{
        .check = builder.step("check", "Compile every artifact without running it"),
        .continuous_integration = builder.step("ci", "Run every check, test, lint, and fuzz smoke"),
        .fuzz = builder.step("fuzz", "Run a fuzzer: zig build fuzz -- <fuzzer> [seed] [events]"),
        .fuzz_build = builder.step("fuzz:build", "Compile the fuzzers without running them"),
        .fuzz_smoke = builder.step("fuzz:smoke", "Run every fuzzer briefly with a fixed seed"),
        .lint = builder.step("lint", "Lint the Zig sources with tigerstyle-lsp"),
        .run = builder.step("run", "Run the server"),
        .test_all = builder.step("test", "Run every test suite and the format check"),
        .test_format = builder.step("test:fmt", "Check that every source file is formatted"),
        .test_unit = builder.step("test:unit", "Run the unit tests and the tidy check"),
        .test_web = builder.step(
            "test:web",
            "Compare the server with the frontend's fake tracker over HTTP",
        ),
        .tidy_fix = builder.step("tidy-fix", "Repair the whitespace tidy checks"),
        .web = builder.step("web", "Type-check, lint, and test the frontend"),
    };

    assert(result.check != result.test_all);
    assert(result.fuzz != result.fuzz_smoke);

    return result;
}

fn module_create(context: *const Context, root: []const u8) *std.Build.Module {
    assert(root.len > 0);
    assert(std.mem.endsWith(u8, root, ".zig"));

    return context.builder.createModule(.{
        .root_source_file = context.builder.path(root),
        .target = context.target,
        .optimize = context.optimize,
        .omit_frame_pointer = false,
        .imports = &.{
            .{ .name = "bounded", .module = context.bounded },
            .{ .name = "json", .module = context.json },
        },
    });
}

fn main_add(context: *const Context) *std.Build.Step.Compile {
    assert(context.steps.run != context.steps.check);
    assert(context.target.result.os.tag == .linux);

    const builder = context.builder;

    const vite = builder.addSystemCommand(&.{
        "node_modules/.bin/vite",
        "build",
        "--logLevel",
        "warn",
        "--emptyOutDir",
        "--outDir",
    });

    vite.setCwd(builder.path("web"));
    vite.has_side_effects = true;

    const dist = vite.addOutputDirectoryArg("dist");

    const bundler = builder.addExecutable(.{
        .name = "assets",
        .root_module = builder.createModule(.{
            .root_source_file = builder.path("tools/assets.zig"),
            .target = builder.graph.host,
            .optimize = .debug,
        }),
    });

    const bundle = builder.addRunArtifact(bundler);

    bundle.addDirectoryArg(dist);
    bundle.has_side_effects = true;

    const output = bundle.addOutputDirectoryArg("assets");
    const module = module_create(context, "src/main.zig");

    module.addImport(
        "assets",
        builder.createModule(.{ .root_source_file = output.path(builder, "assets.zig") }),
    );

    const executable = builder.addExecutable(.{ .name = "docket", .root_module = module });

    builder.installArtifact(executable);

    const run = builder.addRunArtifact(executable);

    run.has_side_effects = true;
    context.steps.run.dependOn(&run.step);

    return executable;
}

fn check_add(context: *const Context, executable: *std.Build.Step.Compile) void {
    assert(context.steps.check != context.steps.test_all);
    assert(executable.kind == .exe);

    context.steps.check.dependOn(&executable.step);
    context.steps.check.dependOn(&unit_tests(context).step);
    context.steps.check.dependOn(&fuzz_executable(context).step);
}

fn unit_tests(context: *const Context) *std.Build.Step.Compile {
    assert(context.filters.len < 64);
    assert(context.target.result.os.tag == .linux);

    return context.builder.addTest(.{
        .name = "unit_tests",
        .root_module = module_create(context, "src/unit_tests.zig"),
        .filters = context.filters,
    });
}

fn unit_tests_add(context: *const Context) void {
    assert(context.steps.test_unit != context.steps.test_all);
    assert(context.steps.test_unit != context.steps.check);

    const run = context.builder.addRunArtifact(unit_tests(context));

    run.setCwd(context.builder.path("."));
    run.has_side_effects = true;

    context.steps.test_unit.dependOn(&run.step);
    context.steps.test_all.dependOn(&run.step);
}

fn format_add(context: *const Context) void {
    assert(format_paths.len > 0);
    assert(context.steps.test_format != context.steps.test_all);

    const format = context.builder.addFmt(.{
        .paths = context.builder.pathList(&format_paths),
        .check = true,
    });

    context.steps.test_format.dependOn(&format.step);
    context.steps.test_all.dependOn(&format.step);
}

fn fuzz_executable(context: *const Context) *std.Build.Step.Compile {
    assert(context.steps.fuzz != context.steps.fuzz_smoke);
    assert(context.target.result.os.tag == .linux);

    return context.builder.addExecutable(.{
        .name = "fuzz",
        .root_module = module_create(context, "src/fuzz_tests.zig"),
    });
}

fn fuzz_add(context: *const Context) void {
    assert(context.steps.fuzz != context.steps.fuzz_build);
    assert(context.steps.fuzz_smoke != context.steps.fuzz_build);

    const executable = fuzz_executable(context);
    const run = context.builder.addRunArtifact(executable);
    const smoke = context.builder.addRunArtifact(executable);

    run.addPassthruArgs();
    run.has_side_effects = true;
    smoke.addArg("smoke");
    smoke.has_side_effects = true;

    context.steps.fuzz.dependOn(&run.step);

    const install = context.builder.addInstallArtifact(executable, .{
        .compiler_rt_dyn_lib_dir = .default,
        .dest_dir = .default,
        .dest_sub_path = null,
        .dylib_symlinks = null,
        .h_dir = .default,
        .implib_dir = .default,
        .pdb_dir = .default,
    });

    context.steps.fuzz_build.dependOn(&install.step);
    context.steps.fuzz_smoke.dependOn(&smoke.step);
}

fn lint_add(context: *const Context) void {
    assert(lint_paths.len > 0);
    assert(context.steps.lint != context.steps.check);

    const lint = context.builder.addSystemCommand(&.{
        "tigerstyle-lsp",
        "check",
        "--format",
        "concise",
    });

    for (lint_paths) |path| lint.addArg(path);

    lint.setCwd(context.builder.path("."));
    lint.has_side_effects = true;

    context.steps.lint.dependOn(&lint.step);
}

fn tidy_fix_add(context: *const Context) void {
    assert(context.steps.tidy_fix != context.steps.check);
    assert(context.builder.graph.host.result.os.tag == .linux);

    const builder = context.builder;

    const tidy = builder.createModule(.{
        .root_source_file = builder.path("src/tidy.zig"),
        .target = builder.graph.host,
        .optimize = .debug,
    });

    const fixer = builder.addExecutable(.{
        .name = "tidy_fix",
        .root_module = builder.createModule(.{
            .root_source_file = builder.path("tools/tidy_fix.zig"),
            .target = builder.graph.host,
            .optimize = .debug,
            .imports = &.{.{ .name = "tidy", .module = tidy }},
        }),
    });

    const run = builder.addRunArtifact(fixer);

    run.addPassthruArgs();
    run.setCwd(builder.path("."));
    run.has_side_effects = true;

    context.steps.tidy_fix.dependOn(&run.step);
}

fn web_add(context: *const Context, executable: *std.Build.Step.Compile) void {
    assert(context.steps.web != context.steps.test_web);
    assert(executable.kind == .exe);

    const builder = context.builder;
    const check = builder.addSystemCommand(&.{ "bun", "run", "check" });

    check.setCwd(builder.path("web"));
    check.has_side_effects = true;

    const differential = builder.addSystemCommand(&.{"env"});

    differential.addPrefixedArtifactArg("DOCKET_BINARY=", executable);

    differential.addArgs(&.{
        "node_modules/.bin/vitest",
        "run",
        "--config",
        "vitest.server.config.ts",
    });

    differential.setCwd(builder.path("web"));
    differential.has_side_effects = true;

    context.steps.web.dependOn(&check.step);
    context.steps.test_web.dependOn(&differential.step);
    context.steps.test_all.dependOn(&check.step);
    context.steps.test_all.dependOn(&differential.step);
}

fn simulation_add(context: *const Context) void {
    assert(context.steps.check != context.steps.test_all);
    assert(context.target.result.os.tag == .linux);

    celeste.simulation(context.builder, .{
        .imports = &.{
            .{ .name = "bounded", .module = context.bounded },
            .{ .name = "json", .module = context.json },
        },
        .root_source_file = context.builder.path("src/simulation.zig"),
        .settings = .{
            .fault_families = .{
                .clock = true,
                .cpu = true,
                .disk_errors = true,
                .disk_full = true,
                .disk_latency = true,
                .kill = false,
                .memory = false,
                .network = false,
                .pause = false,
                .thread_pause = true,
                .throttle = true,
            },
        },
    });
}
