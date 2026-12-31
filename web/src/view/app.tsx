import { Errored, onSettled, Show } from 'solid-js'
import type { Accessor } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { assert } from '../lib/assert'
import { TrackerHTTP } from '../tracker/tracker_http'
import { history_listener, keyboard_listener } from '../workspace/actions'
import { groups_collapsed_load } from '../workspace/groups_collapsed'
import { RouterBrowser } from '../workspace/router'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { aria_boolean } from './aria'
import { Dialogs } from './dialogs'
import { IssueList } from './issue_list'
import { IssuePanel } from './issue_panel'
import { Sidebar } from './sidebar'
import { Toast } from './toast'


interface AppResources {
    readonly controller: AbortController
    readonly timer: number
    readonly workspace: Workspace
}


const TICK_MS = 30_000


export function App(): JSX.Element {
    const now_ms = clock_now()
    const router = new RouterBrowser(globalThis.history, globalThis.location)
    const tracker = new TrackerHTTP(globalThis.location.origin)
    const workspace = new Workspace(tracker, router, now_ms, groups_collapsed_load())

    onSettled(() => app_start(workspace))

    return (
        <WorkspaceContext value={workspace}>
            <Errored fallback={crash_render}>
                <div aria-busy={aria_boolean(!workspace.state.is_ready)} class="app">
                    <Sidebar />
                    <IssueList />
                    <Show when={workspace.state.is_open}>
                        <IssuePanel />
                    </Show>
                    <Dialogs />
                    <Toast />
                </div>
            </Errored>
        </WorkspaceContext>
    )
}

function app_start(workspace: Workspace): () => void {
    assert(!workspace.state.is_ready)
    assert(globalThis.document.body.isConnected)

    const controller = new AbortController()
    const listener = keyboard_listener.bind(undefined, workspace)
    const restore = history_listener.bind(undefined, workspace)
    const tick = workspace.tick.bind(workspace)

    workspace.start()
    globalThis.addEventListener('keydown', listener, { signal: controller.signal })
    globalThis.addEventListener('popstate', restore, { signal: controller.signal })

    const timer = globalThis.setInterval(app_tick, TICK_MS, tick)

    return app_stop.bind(undefined, { controller, timer, workspace })
}

function app_stop(resources: AppResources): void {
    assert(resources.timer > 0)
    assert(!resources.controller.signal.aborted)

    resources.controller.abort()
    globalThis.clearInterval(resources.timer)
    resources.workspace.stop()
}

function app_tick(tick: (now_ms: number) => void): void {
    assert(typeof tick === 'function')
    assert(globalThis.document.body.isConnected)

    tick(clock_now())
}

function clock_now(): number {
    const now_ms = Temporal.Now.instant().epochMilliseconds

    assert(Number.isSafeInteger(now_ms))
    assert(now_ms > 0)

    return now_ms
}

function crash_render(error: Accessor<unknown>): JSX.Element {
    assert(typeof error === 'function')

    return (
        <div class="crash" role="alert">
            <p class="crash-title">docket stopped after an error.</p>
            <p class="crash-detail">{crash_text(error())}</p>
            <button class="button button-primary" onClick={page_reload} type="button">
                Reload
            </button>
        </div>
    )
}

function crash_text(error: unknown): string {
    assert(error !== undefined, 'the error boundary rendered without an error')

    if (Error.isError(error)) return error.message
    if (typeof error === 'string') return error

    return 'A value other than an error was thrown.'
}

function page_reload(event: MouseEvent): void {
    assert(event.type === 'click')
    assert(globalThis.location.href.length > 0)

    globalThis.location.reload()
}
