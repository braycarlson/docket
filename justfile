set shell := ["sh", "-c"]
set windows-shell := ["powershell.exe", "-c"]

bin := home_directory() / ".local/bin"
github := "https://github.com/braycarlson"
release := justfile_directory() / "zig-out/release"
units := env("XDG_CONFIG_HOME", home_directory() / ".config") / "systemd/user"

[doc('Compile every artifact without running it')]
check:
    zig build check

[doc('Run the continuous integration pipeline')]
ci:
    zig build ci
    zig build test:unit -Doptimize=safe

[doc('Format build.zig, every source file, and the tools')]
fmt:
    zig fmt build.zig src tools

[doc('Run a fuzzer: just fuzz <fuzzer> [seed] [events]')]
fuzz *arguments:
    zig build fuzz -- {{ arguments }}

[doc('Build a release, install it with its user service, and restart the service on the new build')]
install: setup
    zig build --release=safe --prefix '{{ release }}'
    install -D -m 755 '{{ release }}/bin/docket' '{{ bin }}/docket.new'
    mv -f '{{ bin }}/docket.new' '{{ bin }}/docket'
    install -D -m 644 contrib/docket.service '{{ units }}/docket.service'
    systemctl --user daemon-reload
    systemctl --user enable docket.service
    systemctl --user restart docket.service
    sleep 2
    systemctl --user is-active docket.service

[doc('Lint build.zig, every source file, and the tools with tigerstyle-lsp')]
lint:
    tigerstyle-lsp check build.zig src tools --format concise

[default]
[doc('List every recipe')]
list:
    @just --list

[doc('Register the MCP server with Claude Code at user scope')]
mcp:
    claude mcp add --transport http --scope user docket http://127.0.0.1:4747/mcp < /dev/null

[doc('Build and run the server in place of the installed service')]
run:
    -systemctl --user stop docket.service
    zig build run

[doc('Clone the Zig dependencies beside this repository and install the frontend dependencies')]
setup:
    test -d ../bounded-zig || git clone '{{ github }}/bounded-zig.git' ../bounded-zig
    test -d ../celeste || git clone '{{ github }}/celeste.git' ../celeste
    test -d ../celeste-zig || git clone '{{ github }}/celeste-zig.git' ../celeste-zig
    test -d ../json-zig || git clone '{{ github }}/json-zig.git' ../json-zig
    bun install --cwd web

[doc('Run the simulation under celeste: just simulate [seeds]')]
simulate seeds="16":
    zig build simulate -Dseeds={{ seeds }}

[doc('Run every test suite and the format check')]
test:
    zig build test

[doc('Run the unit tests and the tidy check: just test-unit [filter]')]
test-unit filter="":
    zig build test:unit {{ if filter == "" { "" } else { "-Dtest-filter=" + filter } }}

[doc('Compare the server with the fake tracker in the frontend over HTTP')]
test-web:
    zig build test:web

[doc('Repair the whitespace the tidy check reports: just tidy-fix [path]')]
tidy-fix path="":
    zig build tidy-fix {{ if path == "" { "" } else { "-- " + path } }}

[doc('Remove the user service, the installed binary, and the MCP server, keeping the journal')]
uninstall:
    -systemctl --user disable --now docket.service
    rm -f '{{ units }}/docket.service' '{{ bin }}/docket'
    systemctl --user daemon-reload
    -claude mcp remove --scope user docket < /dev/null

[doc('Type-check, lint, and test the frontend')]
web:
    zig build web

[doc('Run the frontend in the Vite development server against the installed service')]
web-run:
    bun run --cwd web dev
