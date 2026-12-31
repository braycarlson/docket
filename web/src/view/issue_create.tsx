import { createEffect, createSignal, For, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { estimate_parse } from '../domain/estimate'
import {
    PRIORITIES,
    priority_parse,
    PRIORITY_TITLES,
    status_parse,
    STATUS_TITLES,
    STATUSES,
} from '../domain/issue'
import { is_project_key } from '../domain/issue_key'
import { DESCRIPTION_LENGTH_MAX, INPUT_LENGTH_MAX, TITLE_LENGTH_MAX } from '../domain/limits'
import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { form_key, form_text } from './form'
import { LabelOptions, labels_checked } from './label_options'
import { dialog_backdrop_click, dialog_cancel, modal_show } from './modal'
import { dialog_reference } from './reference'
import type { Priority, Project, Status } from '../domain/issue'
import type { IssueDraft } from '../tracker/tracker'


interface CreateBinding {
    readonly workspace: Workspace
}

interface EstimateInput {
    readonly is_valid: boolean
    readonly minutes: number | undefined
}


export function IssueCreate(): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const [dialog, set_dialog] = createSignal<HTMLDialogElement>()

    assert(workspace instanceof Workspace)

    const binding: CreateBinding = { workspace }

    createEffect(() => dialog(), modal_show)

    return (
        <dialog
            aria-label="New issue"
            class="modal"
            onCancel={[dialog_cancel, workspace]}
            onClick={[dialog_backdrop_click, workspace]}
            ref={dialog_reference(set_dialog)}
        >
            <form
                class="form"
                onKeyDown={[create_key, binding]}
                onSubmit={[create_submit, binding]}
            >
                <header class="form-header">
                    <select aria-label="Project" class="select" name="project">
                        <For each={workspace.state.projects}>{project_option_render}</For>
                    </select>
                    <span class="form-heading">New issue</span>
                </header>
                <input
                    aria-label="Title"
                    autofocus
                    class="form-title"
                    maxlength={TITLE_LENGTH_MAX}
                    name="title"
                    placeholder="Issue title"
                    required
                />
                <textarea
                    aria-label="Description"
                    class="form-description"
                    maxlength={DESCRIPTION_LENGTH_MAX}
                    name="description"
                    placeholder="What is wrong and when is it done?"
                />
                <div class="form-row">
                    <select aria-label="Status" class="select" name="status">
                        <For each={STATUSES}>{status_option_render}</For>
                    </select>
                    <select aria-label="Priority" class="select" name="priority">
                        <For each={PRIORITIES}>{priority_option_render}</For>
                    </select>
                    <input
                        aria-label="Estimate"
                        class="input input-short"
                        maxlength={INPUT_LENGTH_MAX}
                        name="estimate"
                        placeholder="Estimate, like 2h"
                    />
                </div>
                <LabelOptions />
                <footer class="form-footer">
                    <span class="form-note">Ctrl Enter to create</span>
                    <button class="button button-primary" type="submit">Create issue</button>
                </footer>
            </form>
        </dialog>
    )
}

function create_draft(workspace: Workspace, data: FormData): IssueDraft | undefined {
    assert(workspace.state.projects.length > 0)
    assert(data.has('title'))

    const project = form_text(data, 'project')

    if (!is_project_key(project)) return undefined

    const status = status_parse(form_text(data, 'status'))

    if (status === undefined) return undefined

    const priority = priority_parse(form_text(data, 'priority'))

    if (priority === undefined) return undefined

    const estimate = estimate_read(form_text(data, 'estimate'))

    if (!estimate.is_valid) {
        workspace.toast_show('Estimate is a number of hours like 1.5 or minutes like 45m.')

        return undefined
    }

    return {
        blocked_by: [],
        description: form_text(data, 'description').trimEnd(),
        estimate_minutes: estimate.minutes,
        labels: labels_checked(workspace.state.labels, data),
        parent: undefined,
        priority,
        project,
        status,
        title: form_text(data, 'title').trim(),
    }
}

function estimate_read(text: string): EstimateInput {
    assert(text.length <= INPUT_LENGTH_MAX)
    assert(!text.includes('\n'))

    const trimmed = text.trim()

    if (trimmed.length === 0) return { is_valid: true, minutes: undefined }

    const minutes = estimate_parse(trimmed)

    return { is_valid: minutes !== undefined, minutes }
}

function create_key(binding: CreateBinding, event: KeyboardEvent): void {
    assert(event.currentTarget instanceof HTMLFormElement)
    assert(binding.workspace.state.is_ready)

    form_key(event.currentTarget, event)
}

function create_submit(binding: CreateBinding, event: SubmitEvent): void {
    assert(event.currentTarget instanceof HTMLFormElement)
    assert(binding.workspace.state.is_ready)

    event.preventDefault()

    const draft = create_draft(binding.workspace, new FormData(event.currentTarget))

    if (draft !== undefined) void binding.workspace.issue_create(draft)
}

function priority_option_render(priority: Priority): JSX.Element {
    return (
        <option selected={priority === 'none'} value={priority}>
            {PRIORITY_TITLES[priority]}
        </option>
    )
}

function project_option_render(project: Project): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    return (
        <option selected={workspace.state.project === project.key} value={project.key}>
            {project.name}
        </option>
    )
}

function status_option_render(status: Status): JSX.Element {
    return <option selected={status === 'todo'} value={status}>{STATUS_TITLES[status]}</option>
}
