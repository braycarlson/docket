import { createEffect, createSignal, Show, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { PROJECT_KEY_LENGTH_MAX, PROJECT_NAME_LENGTH_MAX } from '../domain/limits'
import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { form_text } from './form'
import { dialog_backdrop_click, dialog_cancel, modal_show } from './modal'
import { dialog_reference } from './reference'


export function ProjectCreate(): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const [dialog, set_dialog] = createSignal<HTMLDialogElement>()

    assert(workspace instanceof Workspace)

    createEffect(() => dialog(), modal_show)

    return (
        <dialog
            aria-label="New project"
            class="modal modal-small"
            onCancel={[dialog_cancel, workspace]}
            onClick={[dialog_backdrop_click, workspace]}
            ref={dialog_reference(set_dialog)}
        >
            <form class="form" onSubmit={[project_submit, workspace]}>
                <header class="form-header">
                    <span class="form-heading">New project</span>
                </header>
                <Show when={workspace.state.projects.length === 0}>
                    <p class="form-note">Every issue belongs to a project. Create one first.</p>
                </Show>
                <label class="field">
                    <span class="field-label">Name</span>
                    <input
                        autofocus
                        class="input"
                        maxlength={PROJECT_NAME_LENGTH_MAX}
                        name="name"
                        placeholder="Billing API"
                        required
                    />
                </label>
                <label class="field">
                    <span class="field-label">Key</span>
                    <input
                        class="input input-key"
                        maxlength={PROJECT_KEY_LENGTH_MAX}
                        name="key"
                        placeholder="API"
                        required
                    />
                </label>
                <p class="form-note">Issue keys start with it, like API-12.</p>
                <footer class="form-footer">
                    <button class="button button-primary" type="submit">Create project</button>
                </footer>
            </form>
        </dialog>
    )
}

function project_submit(workspace: Workspace, event: SubmitEvent): void {
    assert(event.currentTarget instanceof HTMLFormElement)
    assert(workspace.state.is_ready)

    event.preventDefault()

    const data = new FormData(event.currentTarget)

    const key = form_text(data, 'key')
        .trim()
        .toUpperCase()

    const name = form_text(data, 'name').trim()

    void workspace.project_create({ key, name })
}
