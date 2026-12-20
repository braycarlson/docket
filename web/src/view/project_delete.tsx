import { createEffect, createSignal, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { dialog_backdrop_click, dialog_cancel, modal_show } from './modal'
import { dialog_reference } from './reference'


export function ProjectDelete(): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const [dialog, set_dialog] = createSignal<HTMLDialogElement>()

    assert(workspace instanceof Workspace)

    createEffect(() => dialog(), modal_show)

    return (
        <dialog
            aria-label="Delete project"
            class="modal modal-small"
            onCancel={[dialog_cancel, workspace]}
            onClick={[dialog_backdrop_click, workspace]}
            ref={dialog_reference(set_dialog)}
        >
            <form class="form" onSubmit={[project_delete_submit, workspace]}>
                <header class="form-header">
                    <span class="form-heading">Delete {project_name(workspace)}</span>
                </header>
                <p class="form-note">
                    {project_issue_count(workspace)} issues and their comments are deleted with it.
                </p>
                <footer class="form-footer">
                    <button
                        class="button"
                        onClick={[project_delete_cancel, workspace]}
                        type="button"
                    >
                        Cancel
                    </button>
                    <button autofocus class="button button-danger" type="submit">
                        Delete project
                    </button>
                </footer>
            </form>
        </dialog>
    )
}

function project_delete_cancel(workspace: Workspace, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(workspace.state.dialog === 'project_delete')

    workspace.dialog_close()
}

function project_delete_submit(workspace: Workspace, event: SubmitEvent): void {
    assert(event.currentTarget instanceof HTMLFormElement)
    assert(workspace.state.is_ready)

    event.preventDefault()

    const key = workspace.state.project

    if (key === undefined) {
        workspace.dialog_close()

        return
    }

    void workspace.project_delete(key)
}

function project_issue_count(workspace: Workspace): number {
    assert(workspace.state.is_ready)

    const key = workspace.state.project
    const count = workspace.state.issues.filter((issue) => issue.project === key).length

    assert(count <= workspace.state.issues.length)

    return count
}

function project_name(workspace: Workspace): string {
    assert(workspace.state.is_ready)
    assert(workspace.state.dialog === 'project_delete')

    const key = workspace.state.project
    const project = workspace.state.projects.find((candidate) => candidate.key === key)

    return project?.name ?? ''
}
