import { createEffect, createSignal, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { popover_reference } from './reference'


interface ToastState {
    readonly element: HTMLDivElement | undefined
    readonly message: string | undefined
}


export function Toast(): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const [element, set_element] = createSignal<HTMLDivElement>()

    assert(workspace instanceof Workspace)

    createEffect(() => ({ element: element(), message: workspace.state.toast }), toast_apply)

    return (
        <div class="toast" popover="manual" ref={popover_reference(set_element)} role="status">
            <div class="toast-body">
                <span class="toast-text">{workspace.state.toast}</span>
                <button class="toast-dismiss" onClick={[toast_dismiss, workspace]} type="button">
                    Dismiss
                </button>
            </div>
        </div>
    )
}

function toast_apply(state: ToastState): void {
    assert(state.message === undefined || state.message.length > 0)
    assert(state.element === undefined || state.element.popover === 'manual')

    if (state.element === undefined) return
    if (state.element.matches(':popover-open')) state.element.hidePopover()
    if (state.message !== undefined) state.element.showPopover()
}

function toast_dismiss(workspace: Workspace, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(workspace.state.toast !== undefined)

    workspace.toast_clear()
}
