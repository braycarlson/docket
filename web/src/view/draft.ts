import { flush } from 'solid-js'
import type { Accessor, Setter } from 'solid-js'

import { description_check, TEXT_UNITS_MAX, title_check } from '../domain/text_rules'
import { assert } from '../lib/assert'
import type { Issue } from '../domain/issue'
import type { TextProblem } from '../domain/text_rules'
import type { Workspace } from '../workspace/workspace'


type DraftField = 'description' | 'title'

interface DraftProperties {
    readonly issue: Issue
}

export interface DraftBinding {
    readonly draft: Accessor<string>
    readonly field: DraftField
    readonly properties: DraftProperties
    readonly set_draft: Setter<string>
    readonly workspace: Workspace
}


export function draft_input(binding: DraftBinding, event: InputEvent): void {
    assert(event.type === 'input')
    assert(binding.workspace.state.is_ready)

    const field = event.currentTarget

    assert(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)

    binding.set_draft(field.value)
}

export function draft_key(binding: DraftBinding, event: KeyboardEvent): void {
    assert(binding.workspace.state.is_ready)
    assert(event.currentTarget instanceof HTMLElement)

    if (event.key === 'Escape') {
        event.stopPropagation()
        binding.set_draft(binding.properties.issue[binding.field])
        flush()
        assert(binding.draft() === binding.properties.issue[binding.field])
        event.currentTarget.blur()
    } else if (is_draft_commit(binding, event)) {
        event.preventDefault()
        draft_submit(binding, event.currentTarget)
    } else {
        assert(event.key.length > 0)
    }
}

export function draft_leave(binding: DraftBinding, event: FocusEvent): void {
    assert(event.type === 'blur')
    assert(binding.workspace.state.is_ready)

    draft_commit(binding)
}

function draft_commit(binding: DraftBinding): void {
    assert(binding.workspace.state.is_ready)
    assert(binding.draft().length <= TEXT_UNITS_MAX)

    const { issue } = binding.properties
    const value = draft_value(binding)
    const problem = draft_problem(binding.field, value)

    if (problem !== undefined) {
        binding.workspace.toast_show(problem.message)
        binding.set_draft(issue[binding.field])

        return
    }

    binding.workspace.issue_change(issue.key, { field: binding.field, value })
}

function draft_problem(field: DraftField, value: string): TextProblem | undefined {
    assert(value.length <= TEXT_UNITS_MAX)
    assert(field.length > 0)

    if (field === 'title') return title_check(value)

    return description_check(value)
}

function draft_submit(binding: DraftBinding, element: HTMLElement): void {
    assert(binding.workspace.state.is_ready)
    assert(element.isConnected)

    const problem = draft_problem(binding.field, draft_value(binding))

    if (problem === undefined) {
        element.blur()

        return
    }

    binding.workspace.toast_show(problem.message)
}

function draft_value(binding: DraftBinding): string {
    assert(binding.field.length > 0)
    assert(binding.draft().length <= TEXT_UNITS_MAX)

    if (binding.field === 'title') return binding.draft().trim()

    return binding.draft().trimEnd()
}

function is_draft_commit(binding: DraftBinding, event: KeyboardEvent): boolean {
    assert(event.type === 'keydown')
    assert(binding.field.length > 0)

    if (event.key !== 'Enter') return false
    if (binding.field === 'title') return true

    return event.ctrlKey || event.metaKey
}
