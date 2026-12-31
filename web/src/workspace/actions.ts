import { ISSUE_BLOCKER_COUNT_MAX, PROJECT_COUNT_MAX } from '../domain/limits'
import { project_at } from '../domain/project_order'
import { assert, unreachable } from '../lib/assert'
import { key_command } from './keyboard'
import type { Issue, IssueKey, LabelName } from '../domain/issue'
import type { IssueChange } from '../tracker/tracker'
import type { KeyAction, KeyCommand } from './keyboard'
import type { PickerValue } from './picker_options'
import type { Workspace } from './workspace'
import type { PickerKind } from './workspace_state'


interface IssuePick {
    readonly key: IssueKey | undefined
    readonly kind: PickerKind
    readonly value: IssueKey | undefined
}


const SELECTOR_FIELDS = 'input, textarea, select, [contenteditable="true"]'
const SELECTOR_FILTER = '#issue-filter'


export function history_listener(workspace: Workspace, event: PopStateEvent): void {
    assert(event.type === 'popstate')
    assert(workspace.state.projects.length <= PROJECT_COUNT_MAX)

    if (!workspace.state.is_ready) return

    workspace.route_restore()
}

export function keyboard_listener(workspace: Workspace, event: KeyboardEvent): void {
    assert(event.type === 'keydown')
    assert(event.key.length > 0)

    if (!workspace.state.is_ready) return
    if (workspace.state.picker !== undefined) return
    if (workspace.state.dialog !== undefined) return

    const command = key_command({
        is_alternate: event.altKey,
        is_control: event.ctrlKey || event.metaKey,
        is_typing: is_typing_target(event.target),
        key: event.key,
    })

    if (command === undefined) return

    event.preventDefault()
    keyboard_run(workspace, command)
}

export function keyboard_run(workspace: Workspace, command: KeyCommand): void {
    assert(workspace.state.is_ready)
    assert(command.kind.length > 0)

    switch (command.kind) {
        case 'action': {
            action_run(workspace, command.action)

            break
        }

        case 'picker': {
            picker_open_selected(workspace, command.picker)

            break
        }

        case 'project': {
            project_select_index(workspace, command.index)

            break
        }

        case 'step': {
            workspace.issue_step(command.step)

            break
        }

        default: {
            unreachable(command)
        }
    }
}

export function list_toggle<Item>(items: readonly Item[], item: Item): Item[] {
    assert(items.length <= ISSUE_BLOCKER_COUNT_MAX)
    assert(item !== undefined)

    if (items.includes(item)) return items.filter((candidate) => candidate !== item)

    return [...items, item]
}

export function picker_choose(workspace: Workspace, value: PickerValue): void {
    assert(workspace.state.picker !== undefined)
    assert(value.kind.length > 0)

    const { issue: key, kind } = workspace.state.picker

    switch (value.kind) {
        case 'action': {
            workspace.picker_dialog_open(value.action)

            break
        }

        case 'estimate': {
            issue_field_set(workspace, key, { field: 'estimate_minutes', value: value.minutes })

            break
        }

        case 'issue': {
            issue_pick(workspace, { key, kind, value: value.key })

            break
        }

        case 'label': {
            labels_toggle(workspace, key, value.name)

            break
        }

        case 'label_new': {
            label_create_add(workspace, key, value.name)

            break
        }

        case 'label_open': {
            workspace.picker_close()
            workspace.label_select(value.name)

            break
        }

        case 'priority': {
            issue_field_set(workspace, key, { field: 'priority', value: value.priority })

            break
        }

        case 'project': {
            workspace.picker_close()
            workspace.project_select(value.key)

            break
        }

        case 'status': {
            issue_field_set(workspace, key, { field: 'status', value: value.status })

            break
        }

        default: {
            unreachable(value)
        }
    }
}

function action_run(workspace: Workspace, action: KeyAction): void {
    assert(workspace.state.is_ready)
    assert(action.length > 0)

    switch (action) {
        case 'close': {
            if (workspace.state.is_open) workspace.issue_close()

            break
        }

        case 'create': {
            workspace.dialog_open('create')

            break
        }

        case 'filter': {
            globalThis.document.querySelector<HTMLInputElement>(SELECTOR_FILTER)?.focus()

            break
        }

        case 'help': {
            workspace.dialog_open('help')

            break
        }

        case 'palette': {
            workspace.picker_open({ anchor: undefined, issue: undefined, kind: 'palette' })

            break
        }

        case 'toggle': {
            issue_toggle(workspace)

            break
        }

        default: {
            unreachable(action)
        }
    }
}

function is_typing_target(target: EventTarget | null): boolean {
    assert(target === null || typeof target === 'object')

    if (!(target instanceof Element)) return false

    return target.closest(SELECTOR_FIELDS) !== null
}

function issue_required(workspace: Workspace, key: IssueKey): Issue {
    assert(key.length > 0)
    assert(workspace.state.is_ready)

    const issue = workspace.state.issues.find((candidate) => candidate.key === key)

    assert(issue !== undefined, `${key} is not in the workspace`)

    return issue
}

function issue_toggle(workspace: Workspace): void {
    assert(workspace.state.is_ready)
    assert(workspace.state.picker === undefined)

    const key = workspace.state.issue_selected

    if (key === undefined) return

    workspace.issue_toggle(key)
}

function issue_field_set(
    workspace: Workspace,
    key: IssueKey | undefined,
    change: IssueChange,
): void {
    assert(key !== undefined, `setting ${change.field} needs an issue`)
    assert(workspace.state.picker !== undefined)

    workspace.picker_close()
    workspace.issue_change(key, change)
}

function issue_pick(workspace: Workspace, pick: IssuePick): void {
    assert(workspace.state.picker !== undefined)
    assert(pick.kind !== 'labels')

    if (pick.kind === 'palette') {
        workspace.picker_close()

        if (pick.value !== undefined) workspace.issue_open(pick.value)

        return
    }

    assert(pick.key !== undefined, `the ${pick.kind} picker has no issue`)

    if (pick.kind === 'parent') {
        issue_field_set(workspace, pick.key, { field: 'parent', value: pick.value })

        return
    }

    assert(pick.kind === 'blockers')
    assert(pick.value !== undefined)

    const issue = issue_required(workspace, pick.key)

    const blocked_by = list_toggle(issue.blocked_by, pick.value)

    workspace.issue_change(pick.key, { field: 'blocked_by', value: blocked_by })
}

async function label_add(
    workspace: Workspace,
    key: IssueKey,
    pending: Promise<LabelName | undefined>,
): Promise<void> {
    const name = await pending

    assert(key.length > 0)

    if (name === undefined) return

    const issue = issue_required(workspace, key)

    workspace.issue_change(key, { field: 'labels', value: [...issue.labels, name] })
}

function label_create_add(workspace: Workspace, key: IssueKey | undefined, name: string): void {
    assert(key !== undefined, 'creating a label needs an issue')
    assert(name.length > 0)

    workspace.picker_query_set('')
    void label_add(workspace, key, workspace.label_create(name))
}

function labels_toggle(workspace: Workspace, key: IssueKey | undefined, name: LabelName): void {
    assert(key !== undefined, 'toggling a label needs an issue')
    assert(name.length > 0)

    const issue = issue_required(workspace, key)

    workspace.issue_change(key, { field: 'labels', value: list_toggle(issue.labels, name) })
}

function picker_open_selected(workspace: Workspace, kind: PickerKind): void {
    assert(workspace.state.is_ready)
    assert(kind !== 'palette')

    const key = workspace.state.issue_selected

    if (key === undefined) return

    workspace.picker_open({ anchor: undefined, issue: key, kind })
}

function project_select_index(workspace: Workspace, index: number): void {
    assert(Number.isSafeInteger(index))
    assert(index >= 0)

    if (index === 0) {
        workspace.project_select(undefined)

        return
    }

    const project = project_at(workspace.project_sections(), index - 1)

    if (project !== undefined) workspace.project_select(project.key)
}
