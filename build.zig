const std = @import("std");
const celeste = @import("celeste_zig");

const assert = std.debug.assert;

const Artifact = struct {
    name: []const u8,
    root: []const u8,
};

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

const artifact_assets: Artifact = .{ .name = "assets", .root = "tools/assets.zig" };
const artifact_fuzz: Artifact = .{ .name = "fuzz", .root = "src/fuzz_tests.zig" };
const artifact_main: Artifact = .{ .name = "docket", .root = "src/main.zig" };
const artifact_tests: Artifact = .{ .name = "unit_tests", .root = "src/unit_tests.zig" };
const artifact_tidy_fix: Artifact = .{ .name = "tidy_fix", .root = "tools/tidy_fix.zig" };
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

    const target = builder.standardTargetOptions(.{ .whitelist = null, .default_target = .{} });
    const optimize = builder.standardOptimizeOption(.{ .preferred_optimize_mode = null });
    const options = .{ .optimize = optimize, .target = target };

    const context = Context{
        .bounded = builder.dependency("bounded", options).module("bounded"),
        .builder = builder,
        .filters = filters,
        .json = builder.dependency("json", options).module("json"),
        .optimize = optimize,
        .steps = steps_declare(builder),
        .target = target,
    };

    assert(context.target.result.os.tag == .linux);

    const main = executable(&context, &artifact_main);

    main.root_module.addImport("assets", assets(&context));

    add_check(&context, main);
    add_format(&context);
    add_fuzz(&context);
    add_lint(&context);
    add_run(&context, main);
    add_simulation(&context);
    add_tidy_fix(&context);
    add_unit_tests(&context);
    add_web(&context, main);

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
        .run = builder.step("run", "Build and run the server"),
        .test_all = builder.step("test", "Run every test suite and the format check"),
        .test_format = builder.step("test:fmt", "Check that every source file is formatted"),
        .test_unit = builder.step("test:unit", "Run the unit tests and the tidy check"),
        .test_web = builder.step(
            "test:web",
            "Compare the server with the frontend's fake tracker over HTTP",
        ),
        .tidy_fix = builder.step("tidy-fix", "Repair the whitespace the tidy check reports"),
        .web = builder.step("web", "Type-check, lint, and test the frontend"),
    };

    assert(result.check != result.test_all);
    assert(result.fuzz != result.fuzz_smoke);

    return result;
}

fn module(context: *const Context, artifact: *const Artifact) *std.Build.Module {
    assert(artifact.name.len > 0);
    assert(std.mem.startsWith(u8, artifact.root, "src/"));

    return context.builder.createModule(.{
        .root_source_file = context.builder.path(artifact.root),
        .target = context.target,
        .optimize = context.optimize,
        .omit_frame_pointer = false,
        .imports = &.{
            .{ .name = "bounded", .module = context.bounded },
            .{ .name = "json", .module = context.json },
        },
    });
}

fn assets(context: *const Context) *std.Build.Module {
    assert(context.target.result.os.tag == .linux);
    assert(std.mem.startsWith(u8, artifact_assets.root, "tools/"));

    const builder = context.builder;

    const vite = builder.addSystemCommand(&.{
        "node_modules/.bin/vite",
        "build",
        "--logLevel",
        "warn",
        "--emptyOutDir",
        "--outDir",
    });

    const frontend = vite.addOutputDirectoryArg("dist");

    vite.setCwd(builder.path("web"));
    vite.has_side_effects = true;

    const bundler = builder.addRunArtifact(tool(context, &artifact_assets, &.{}));

    bundler.addDirectoryArg(frontend);
    bundler.has_side_effects = true;

    const bundle = bundler.addOutputDirectoryArg("assets");
    return builder.createModule(.{ .root_source_file = bundle.path(builder, "assets.zig") });
}

fn executable(context: *const Context, artifact: *const Artifact) *std.Build.Step.Compile {
    assert(artifact.name.len > 0);
    assert(std.mem.endsWith(u8, artifact.root, ".zig"));

    return context.builder.addExecutable(.{
        .name = artifact.name,
        .root_module = module(context, artifact),
    });
}

fn tool(
    context: *const Context,
    artifact: *const Artifact,
    imports: []const std.Build.Module.Import,
) *std.Build.Step.Compile {
    assert(artifact.name.len > 0);
    assert(std.mem.startsWith(u8, artifact.root, "tools/"));

    return context.builder.addExecutable(.{
        .name = artifact.name,
        .root_module = context.builder.createModule(.{
            .root_source_file = context.builder.path(artifact.root),
            .target = context.builder.graph.host,
            .optimize = .debug,
            .imports = imports,
        }),
    });
}

fn unit_tests(context: *const Context) *std.Build.Step.Compile {
    assert(context.filters.len < 64);
    assert(artifact_tests.root.len > 0);

    return context.builder.addTest(.{
        .name = artifact_tests.name,
        .root_module = module(context, &artifact_tests),
        .filters = context.filters,
    });
}

fn add_check(context: *const Context, main: *std.Build.Step.Compile) void {
    assert(context.steps.check != context.steps.test_all);
    assert(main.kind == .exe);

    context.steps.check.dependOn(&main.step);
    context.steps.check.dependOn(&executable(context, &artifact_fuzz).step);
    context.steps.check.dependOn(&unit_tests(context).step);
}

fn add_format(context: *const Context) void {
    assert(format_paths.len > 0);
    assert(context.steps.test_format != context.steps.test_all);

    const format = context.builder.addFmt(.{
        .paths = context.builder.pathList(&format_paths),
        .check = true,
    });

    context.steps.test_format.dependOn(&format.step);
    context.steps.test_all.dependOn(&format.step);
}

fn add_fuzz(context: *const Context) void {
    assert(context.steps.fuzz != context.steps.fuzz_smoke);
    assert(artifact_fuzz.root.len > 0);

    const fuzz = executable(context, &artifact_fuzz);
    const fuzz_run = context.builder.addRunArtifact(fuzz);
    const fuzz_smoke = context.builder.addRunArtifact(fuzz);

    const fuzz_install = context.builder.addInstallArtifact(fuzz, .{
        .dest_dir = .default,
        .pdb_dir = .default,
        .compiler_rt_dyn_lib_dir = .default,
        .h_dir = .default,
        .implib_dir = .default,
        .dylib_symlinks = null,
        .dest_sub_path = null,
    });

    fuzz_run.addPassthruArgs();
    fuzz_smoke.addArg("smoke");

    context.steps.fuzz.dependOn(&fuzz_run.step);
    context.steps.fuzz_build.dependOn(&fuzz_install.step);
    context.steps.fuzz_smoke.dependOn(&fuzz_smoke.step);
}

fn add_lint(context: *const Context) void {
    assert(lint_paths.len > 0);
    assert(context.steps.lint != context.steps.check);

    const lint = context.builder.addSystemCommand(&.{
        "tigerstyle-lsp",
        "check",
        "--format",
        "concise",
    });

    lint.addArgs(&lint_paths);
    lint.setCwd(context.builder.path("."));
    lint.has_side_effects = true;

    context.steps.lint.dependOn(&lint.step);
}

fn add_run(context: *const Context, main: *std.Build.Step.Compile) void {
    assert(context.steps.run != context.steps.check);
    assert(main.kind == .exe);

    const run = context.builder.addRunArtifact(main);

    context.builder.installArtifact(main);

    context.steps.run.dependOn(&run.step);
}

fn add_simulation(context: *const Context) void {
    assert(context.steps.check != context.steps.test_all);
    assert(context.target.result.os.tag == .linux);

    celeste.simulation(context.builder, &.{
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

fn add_tidy_fix(context: *const Context) void {
    assert(context.steps.tidy_fix != context.steps.check);
    assert(context.builder.graph.host.result.os.tag == .linux);

    const tidy = context.builder.createModule(.{
        .root_source_file = context.builder.path("src/tidy.zig"),
        .target = context.builder.graph.host,
        .optimize = .debug,
    });

    const run = context.builder.addRunArtifact(tool(
        context,
        &artifact_tidy_fix,
        &.{.{ .name = "tidy", .module = tidy }},
    ));

    run.addPassthruArgs();
    run.setCwd(context.builder.path("."));
    run.has_side_effects = true;

    context.steps.tidy_fix.dependOn(&run.step);
}

fn add_unit_tests(context: *const Context) void {
    assert(context.steps.test_unit != context.steps.test_all);
    assert(artifact_tests.root.len > 0);

    const run = context.builder.addRunArtifact(unit_tests(context));

    run.setCwd(context.builder.path("."));
    run.has_side_effects = true;

    context.steps.test_unit.dependOn(&run.step);
    context.steps.test_all.dependOn(&run.step);
}

fn add_web(context: *const Context, main: *std.Build.Step.Compile) void {
    assert(context.steps.web != context.steps.test_web);
    assert(main.kind == .exe);

    const check = context.builder.addSystemCommand(&.{ "bun", "run", "check" });

    check.setCwd(context.builder.path("web"));
    check.has_side_effects = true;

    const differential = context.builder.addSystemCommand(&.{"env"});

    differential.addPrefixedArtifactArg("DOCKET_BINARY=", main);

    differential.addArgs(&.{
        "node_modules/.bin/vitest",
        "run",
        "--config",
        "vitest.server.config.ts",
    });

    differential.setCwd(context.builder.path("web"));
    differential.has_side_effects = true;

    context.steps.web.dependOn(&check.step);
    context.steps.test_web.dependOn(&differential.step);
    context.steps.test_all.dependOn(&check.step);
    context.steps.test_all.dependOn(&differential.step);
}
