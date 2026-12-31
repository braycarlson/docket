import { spawn } from 'node:child_process'
import { once } from 'node:events'

import { assert } from '../../src/lib/assert'
import type { ChildProcessByStdio } from 'node:child_process'
import type { Readable } from 'node:stream'


export interface Server {
    readonly child: ChildProcessByStdio<null, null, Readable>
    readonly origin: string
}


const OUTPUT_LENGTH_MAX = 65_536
const PATTERN_SERVING = /serving http:\/\/127\.0\.0\.1:(?<port>\d+) /v


class ServingWatch {
    #is_serving = false
    readonly #resolvers = Promise.withResolvers<number>()
    #text = ''

    public get port(): Promise<number> {
        return this.#resolvers.promise
    }

    public data(chunk: string): void {
        assert(chunk.length > 0)
        assert(this.#text.length <= OUTPUT_LENGTH_MAX)

        if (this.#is_serving) return

        this.#text += chunk

        const port = PATTERN_SERVING.exec(this.#text)?.groups?.['port']

        if (port === undefined) return

        this.#is_serving = true
        this.#resolvers.resolve(Number(port))
    }

    public exit(code: number | null): void {
        assert(code === null || Number.isSafeInteger(code))
        assert(this.#text.length <= OUTPUT_LENGTH_MAX)

        const status = String(code)
        const message = `docket exited with ${status} before serving: ${this.#text}`

        this.#resolvers.reject(new Error(message))
    }
}


export async function server_start(directory: string, port: number): Promise<Server> {
    assert(directory.startsWith('/'))
    assert(Number.isSafeInteger(port))

    const binary = process.env['DOCKET_BINARY']

    assert(binary !== undefined, 'DOCKET_BINARY names the docket server; run zig build test:web')

    const child = spawn(binary, [], {
        env: { DOCKET_DATA: directory, DOCKET_PORT: String(port) },
        stdio: ['ignore', 'ignore', 'pipe'],
    })

    const watch = new ServingWatch()

    assert(child.pid !== undefined, `could not start ${binary}`)

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', watch.data.bind(watch))
    child.once('exit', watch.exit.bind(watch))

    return server_settle(watch.port, child)
}

export async function server_stop(server: Server): Promise<void> {
    assert(server.child.pid !== undefined)
    assert(server.origin.length > 0)

    const exited = once(server.child, 'exit')

    server.child.kill('SIGKILL')

    return exit_settle(exited)
}

async function exit_settle(pending: Promise<unknown[]>): Promise<void> {
    const values = await pending

    assert(values.length > 0)
    assert(values.length <= 2)
}

async function server_settle(
    pending: Promise<number>,
    child: ChildProcessByStdio<null, null, Readable>,
): Promise<Server> {
    const port = await pending

    assert(Number.isSafeInteger(port))
    assert(child.pid !== undefined)

    return { child, origin: `http://127.0.0.1:${String(port)}` }
}
