import { createEffect, createSignal, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { LABEL_NAME_LENGTH_MAX } from '../domain/limits'
import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { form_text } from './form'
import { dialog_backdrop_click, dialog_cancel, modal_show } from './modal'
import { dialog_reference } from './reference'


export function LabelCreate(): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const [dialog, set_dialog] = createSignal<HTMLDialogElement>()

    assert(workspace instanceof Workspace)

    createEffect(() => dialog(), modal_show)

    return (
        <dialog
            aria-label="New label"
            class="modal modal-small"
            onCancel={[dialog_cancel, workspace]}
            onClick={[dialog_backdrop_click, workspace]}
            ref={dialog_reference(set_dialog)}
        >
            <form class="form" onSubmit={[label_submit, workspace]}>
                <header class="form-header">
                    <span class="form-heading">New label</span>
                </header>
                <label class="field">
                    <span class="field-label">Name</span>
                    <input
                        autofocus
                        class="input"
                        maxlength={LABEL_NAME_LENGTH_MAX}
                        name="name"
                        placeholder="parser"
                        required
                    />
                </label>
                <p class="form-note">
                    Lowercase letters, digits, and hyphens. Every project shares it.
                </p>
                <footer class="form-footer">
                    <button class="button button-primary" type="submit">Create label</button>
                </footer>
            </form>
        </dialog>
    )
}

function label_submit(workspace: Workspace, event: SubmitEvent): void {
    assert(event.currentTarget instanceof HTMLFormElement)
    assert(workspace.state.is_ready)

    event.preventDefault()

    const name = form_text(new FormData(event.currentTarget), 'name')
        .trim()
        .toLowerCase()
        .replaceAll(' ', '-')

    void workspace.label_create(name)
}
