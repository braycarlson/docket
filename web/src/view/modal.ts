import { assert } from '../lib/assert'
import type { Workspace } from '../workspace/workspace'


export function dialog_backdrop_click(workspace: Workspace, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(workspace.state.is_ready)

    if (event.target !== event.currentTarget) return

    workspace.dialog_close()
}

export function dialog_cancel(workspace: Workspace, event: Event): void {
    assert(event.type === 'cancel')
    assert(workspace.state.is_ready)

    event.preventDefault()
    workspace.dialog_close()
}

export function modal_show(element: HTMLDialogElement | undefined): void {
    assert(element === undefined || element.tagName === 'DIALOG')
    assert(globalThis.document.body.isConnected)

    if (element === undefined) return
    if (element.open) return

    element.showModal()
}
