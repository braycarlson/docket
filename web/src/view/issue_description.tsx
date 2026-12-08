import { createEffect, createSignal, Show, useContext } from 'solid-js'
import type { Setter } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { DESCRIPTION_LENGTH_MAX } from '../domain/limits'
import { text_length } from '../domain/text_rules'
import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { draft_input, draft_key, draft_leave } from './draft'
import { MarkdownView } from './markdown_view'
import { textarea_reference } from './reference'
import type { Issue, IssueKey } from '../domain/issue'
import type { DraftBinding } from './draft'


interface IssueDescriptionProperties {
    readonly issue: Issue
}

interface DescriptionBinding {
    readonly draft: DraftBinding
    readonly set_editing: Setter<boolean>
}


export function IssueDescription(properties: IssueDescriptionProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const [description, set_description] = createSignal(() => properties.issue.description)
    const [editing, set_editing] = createSignal(() => is_editing_initial(properties.issue.key))
    const [field, set_field] = createSignal<HTMLTextAreaElement>()

    assert(workspace instanceof Workspace)

    const draft: DraftBinding = {
        draft: description,
        field: 'description',
        properties,
        set_draft: set_description,
        workspace,
    }

    const binding: DescriptionBinding = { draft, set_editing }

    createEffect(() => field(), field_focus)

    return (
        <>
            <Show
                fallback={
                    <div
                        aria-description="Press Enter to edit"
                        aria-label="Description"
                        class="panel-description-view"
                        onClick={[view_click, binding]}
                        onKeyDown={[view_key, binding]}
                        role="group"
                        tabindex="0"
                    >
                        <Show
                            fallback={
                                <span class="panel-description-empty">Add a description</span>
                            }
                            when={properties.issue.description.length > 0}
                        >
                            <MarkdownView text={properties.issue.description} />
                        </Show>
                    </div>
                }
                when={editing()}
            >
                <div class="panel-description" data-value={description()}>
                    <textarea
                        aria-label="Description"
                        class="panel-description-input"
                        maxlength={DESCRIPTION_LENGTH_MAX}
                        onBlur={[field_leave, binding]}
                        onInput={[draft_input, draft]}
                        onKeyDown={[draft_key, draft]}
                        placeholder="Add a description"
                        ref={textarea_reference(set_field)}
                        value={description()}
                    />
                </div>
            </Show>
            <p class="panel-counter">
                {`${String(text_length(description()))} of ${String(DESCRIPTION_LENGTH_MAX)}`}
            </p>
        </>
    )
}

function field_focus(field: HTMLTextAreaElement | undefined): void {
    assert(field === undefined || field.tagName === 'TEXTAREA')

    if (field === undefined) return
    if (!field.isConnected) return

    const end = field.value.length

    field.focus()
    field.setSelectionRange(end, end)

    assert(globalThis.document.activeElement === field)
}

function field_leave(binding: DescriptionBinding, event: FocusEvent): void {
    assert(event.type === 'blur')
    assert(binding.draft.field === 'description')

    draft_leave(binding.draft, event)
    binding.set_editing(false)
}

function is_editing_initial(key: IssueKey): boolean {
    assert(key.length > 0)

    return false
}

function view_click(binding: DescriptionBinding, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(binding.draft.workspace.state.is_open)

    if (event.target instanceof Element) {
        if (event.target.closest('a') !== null) return
    }

    if (globalThis.getSelection()?.isCollapsed === false) return

    binding.set_editing(true)
}

function view_key(binding: DescriptionBinding, event: KeyboardEvent): void {
    assert(event.type === 'keydown')
    assert(binding.draft.workspace.state.is_open)

    if (event.key !== 'Enter') return
    if (event.target !== event.currentTarget) return

    event.preventDefault()
    event.stopPropagation()
    binding.set_editing(true)
}
