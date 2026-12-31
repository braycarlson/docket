import { createEffect, createSignal, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { issues_labeled } from '../domain/label_order'
import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { dialog_backdrop_click, dialog_cancel, modal_show } from './modal'
import { dialog_reference } from './reference'


export function LabelDelete(): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const [dialog, set_dialog] = createSignal<HTMLDialogElement>()

    assert(workspace instanceof Workspace)

    createEffect(() => dialog(), modal_show)

    return (
        <dialog
            aria-label="Delete label"
            class="modal modal-small"
            onCancel={[dialog_cancel, workspace]}
            onClick={[dialog_backdrop_click, workspace]}
            ref={dialog_reference(set_dialog)}
        >
            <form class="form" onSubmit={[label_delete_submit, workspace]}>
                <header class="form-header">
                    <span class="form-heading">Delete label {workspace.state.label}</span>
                </header>
                <p class="form-note">
                    Issues that lose it in all projects: {label_issue_count(workspace)}. The issues
                    themselves stay.
                </p>
                <footer class="form-footer">
                    <button
                        class="button"
                        onClick={[label_delete_cancel, workspace]}
                        type="button"
                    >
                        Cancel
                    </button>
                    <button autofocus class="button button-danger" type="submit">
                        Delete label
                    </button>
                </footer>
            </form>
        </dialog>
    )
}

function label_delete_cancel(workspace: Workspace, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(workspace.state.dialog === 'label_delete')

    workspace.dialog_close()
}

function label_delete_submit(workspace: Workspace, event: SubmitEvent): void {
    assert(event.currentTarget instanceof HTMLFormElement)
    assert(workspace.state.is_ready)

    event.preventDefault()

    const name = workspace.state.label

    if (name === undefined) {
        workspace.dialog_close()

        return
    }

    void workspace.label_delete(name)
}

function label_issue_count(workspace: Workspace): number {
    assert(workspace.state.is_ready)

    const name = workspace.state.label

    if (name === undefined) return 0

    const count = issues_labeled(workspace.state.issues, name).length

    assert(count <= workspace.state.issues.length)

    return count
}
