# Setup

This page describes how to install docket. The installation requires Linux with systemd, Zig 0.17.1 or later, [Bun](https://bun.sh) and [just](https://github.com/casey/just).

```sh
git clone https://github.com/braycarlson/docket.git
cd docket
just install
```

The command clones the Zig dependencies into the parent directory, builds docket and installs it in `~/.local/bin`. It also installs a user service that starts when you sign in. The board is available at <http://127.0.0.1:4747>.

To build and run docket without the service, use `just run`. This command stops the service.

## MCP Server

To register the MCP server with Claude Code, run this command:

```sh
just mcp
```

Other clients can connect to `http://127.0.0.1:4747/mcp`.

## Configuration

docket is configured with environment variables.

| Variable | Description |
|---|---|
| `DOCKET_DATA` | The absolute path of the data directory. The default is `$XDG_DATA_HOME/docket`, or `~/.local/share/docket` if `XDG_DATA_HOME` is not set. |
| `DOCKET_PORT` | The port of the server. The default is `4747`. |

The projects and issues are stored in `docket.journal` in the data directory. To create a backup, copy this file.

## Uninstall

`just uninstall` removes the service, the program and the MCP server. The data directory is not deleted.
