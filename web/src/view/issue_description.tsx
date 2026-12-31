import { createEffect, createSignal, Show, useContext } from 'solid-js'
import type { Accessor, Setter } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { DESCRIPTION_LENGTH_MAX } from '../domain/limits'
import { text_length } from '../domain/text_rules'
import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { draft_input, draft_key, draft_leave } from './draft'
import { MarkdownView } from './markdown_view'
import { scroller_reference, textarea_reference } from './reference'
import { scroll_reset } from './scroll_reset'
import type { Issue, IssueKey } from '../domain/issue'
import type { DraftBinding } from './draft'


interface IssueDescriptionProperties {
    readonly issue: Issue
}

interface CaretPoint {
    readonly left: number
    readonly top: number
}

interface DescriptionEdit {
    readonly point: CaretPoint | undefined
}

interface DescriptionBinding {
    readonly draft: DraftBinding
    readonly edit: Accessor<DescriptionEdit | undefined>
    readonly set_edit: Setter<DescriptionEdit | undefined>
    readonly set_field: Setter<HTMLTextAreaElement | undefined>
}


export function IssueDescription(properties: IssueDescriptionProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const [description, set_description] = createSignal(() => properties.issue.description)
    const [edit, set_edit] = createSignal(() => edit_initial(properties.issue.key))
    const [field, set_field] = createSignal<HTMLTextAreaElement>()
    const [scroller, set_scroller] = createSignal<HTMLDivElement>()

    assert(workspace instanceof Workspace)

    const draft: DraftBinding = {
        draft: description,
        field: 'description',
        properties,
        set_draft: set_description,
        workspace,
    }

    const binding: DescriptionBinding = { draft, edit, set_edit, set_field }

    createEffect(() => field(), field_focus.bind(undefined, binding))
    createEffect(() => ({ element: scroller(), key: workspace.state.issue_selected }), scroll_reset)

    return (
        <>
            <div
                class="panel-description"
                data-value={field_text(binding)}
                ref={scroller_reference(set_scroller)}
            >
                <Show fallback={view_render(binding)} when={edit()}>
                    {field_render(binding)}
                </Show>
            </div>
            <p class="panel-counter">
                {`${String(text_length(description()))} of ${String(DESCRIPTION_LENGTH_MAX)}`}
            </p>
        </>
    )
}

function caret_offset(field: HTMLTextAreaElement, point: CaretPoint | undefined): number {
    assert(field.isConnected)
    assert(point === undefined || Number.isFinite(point.left))
    assert(point === undefined || Number.isFinite(point.top))

    const end = field.value.length

    if (point === undefined) return end

    const position = globalThis.document.caretPositionFromPoint(point.left, point.top)

    if (position?.offsetNode !== field) return end

    assert(position.offset <= end)

    return position.offset
}

function edit_initial(key: IssueKey): DescriptionEdit | undefined {
    assert(key.length > 0)

    return undefined
}

function field_focus(binding: DescriptionBinding, field: HTMLTextAreaElement | undefined): void {
    assert(binding.draft.field === 'description')
    assert(field === undefined || field.tagName === 'TEXTAREA')

    if (field === undefined) return
    if (!field.isConnected) return

    const caret = caret_offset(field, binding.edit()?.point)

    field.setSelectionRange(caret, caret)
    field.focus()

    assert(globalThis.document.activeElement === field)
}

function field_leave(binding: DescriptionBinding, event: FocusEvent): void {
    assert(event.type === 'blur')
    assert(binding.draft.field === 'description')

    draft_leave(binding.draft, event)
    binding.set_edit(undefined)
}

function field_render(binding: DescriptionBinding): JSX.Element {
    assert(binding.draft.field === 'description')

    return (
        <textarea
            aria-label="Description"
            class="panel-description-input"
            maxlength={DESCRIPTION_LENGTH_MAX}
            onBlur={[field_leave, binding]}
            onInput={[draft_input, binding.draft]}
            onKeyDown={[draft_key, binding.draft]}
            placeholder="Add a description"
            ref={textarea_reference(binding.set_field)}
            value={binding.draft.draft()}
        />
    )
}

function field_text(binding: DescriptionBinding): string | undefined {
    assert(binding.draft.field === 'description')

    if (binding.edit() === undefined) return undefined

    return binding.draft.draft()
}

function view_click(binding: DescriptionBinding, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(binding.draft.workspace.state.is_open)

    if (event.target instanceof Element) {
        if (event.target.closest('a') !== null) return
    }

    if (globalThis.getSelection()?.isCollapsed === false) return

    binding.set_edit({ point: { left: event.clientX, top: event.clientY } })
}

function view_key(binding: DescriptionBinding, event: KeyboardEvent): void {
    assert(event.type === 'keydown')
    assert(binding.draft.workspace.state.is_open)

    if (event.key !== 'Enter') return
    if (event.target !== event.currentTarget) return

    event.preventDefault()
    event.stopPropagation()
    binding.set_edit({ point: undefined })
}

function view_render(binding: DescriptionBinding): JSX.Element {
    assert(binding.draft.field === 'description')

    return (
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
                fallback={<span class="panel-description-empty">Add a description</span>}
                when={binding.draft.properties.issue.description.length > 0}
            >
                <MarkdownView text={binding.draft.properties.issue.description} />
            </Show>
        </div>
    )
}
