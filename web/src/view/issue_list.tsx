import { createEffect, For, Show, useContext } from 'solid-js'
import type { Accessor } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { STATUS_TITLES } from '../domain/issue'
import { GROUP_PAGE_LENGTH, group_rows } from '../domain/issue_order'
import { INPUT_LENGTH_MAX, ISSUE_COUNT_MAX, PROJECT_COUNT_MAX } from '../domain/limits'
import { assert } from '../lib/assert'
import { groups_collapsed_save } from '../workspace/groups_collapsed'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { aria_boolean } from './aria'
import { issue_row_render, label_chip_render } from './issue_row'
import type { Issue, IssueKey, LabelName } from '../domain/issue'
import type { IssueGroup } from '../domain/issue_order'


interface IssueGroupProperties {
    readonly group: IssueGroup
}

interface GroupBinding {
    readonly properties: IssueGroupProperties
    readonly workspace: Workspace
}

interface LabelOpenProperties {
    readonly name: LabelName
}


export function IssueList(): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    createEffect(() => workspace.state.issue_selected, row_reveal)

    return (
        <main class="list">
            <header class="list-header">
                <div class="list-place">
                    <h1 class="list-title">{list_title(workspace)}</h1>
                    <Show when={workspace.state.label}>{label_open_render}</Show>
                </div>
                <label class="filter">
                    <span aria-hidden="true" class="filter-icon" />
                    <input
                        aria-label="Filter issues"
                        class="filter-input"
                        id="issue-filter"
                        maxlength={INPUT_LENGTH_MAX}
                        onInput={[filter_input, workspace]}
                        onKeyDown={[filter_key, workspace]}
                        placeholder="Filter"
                        type="search"
                        value={workspace.state.filter}
                    />
                    <kbd class="filter-hint">/</kbd>
                </label>
                <button
                    class="button button-primary"
                    onClick={[create_open, workspace]}
                    type="button"
                >
                    <span>New issue</span>
                    <kbd>C</kbd>
                </button>
            </header>
            <div class="list-body">
                <For each={workspace.groups()} keyed={group_key}>{group_render}</For>
                <Show when={is_list_empty(workspace)}>
                    <p class="list-empty">{list_empty_text(workspace)}</p>
                </Show>
            </div>
        </main>
    )
}

function create_open(workspace: Workspace, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(workspace.state.is_ready)

    workspace.dialog_open('create')
}

function filter_input(workspace: Workspace, event: InputEvent): void {
    assert(event.currentTarget instanceof HTMLInputElement)
    assert(workspace.state.is_ready)

    workspace.filter_set(event.currentTarget.value)
}

function filter_key(workspace: Workspace, event: KeyboardEvent): void {
    assert(event.type === 'keydown')
    assert(event.currentTarget instanceof HTMLInputElement)

    if (event.key !== 'Escape') return

    event.currentTarget.blur()
    workspace.filter_set('')
}

function group_click(binding: GroupBinding, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(binding.workspace.state.is_ready)

    const collapsed = binding.workspace.group_toggle(binding.properties.group.status)
    const problem = groups_collapsed_save(collapsed)

    if (problem !== undefined) binding.workspace.toast_show(problem)
}

function group_hidden_count(workspace: Workspace, group: IssueGroup): number {
    assert(group.issues.length <= ISSUE_COUNT_MAX)
    assert(workspace.state.groups_shown[group.status] >= GROUP_PAGE_LENGTH)

    return Math.max(0, group.issues.length - workspace.state.groups_shown[group.status])
}

function group_key(group: IssueGroup): string {
    assert(group.status.length > 0)
    assert(group.issues.length <= ISSUE_COUNT_MAX)

    return group.status
}

function group_more_click(binding: GroupBinding, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(binding.workspace.state.is_ready)

    binding.workspace.group_more(binding.properties.group.status)
}

function group_more_text(workspace: Workspace, group: IssueGroup): string {
    assert(group.issues.length <= ISSUE_COUNT_MAX)
    assert(group.status.length > 0)

    const hidden = group_hidden_count(workspace, group)

    if (hidden <= GROUP_PAGE_LENGTH) return `Show ${String(hidden)} more`

    return `Show ${String(GROUP_PAGE_LENGTH)} more (${String(hidden)} remaining)`
}

function group_render(group: Accessor<IssueGroup>): JSX.Element {
    return <IssueGroupView group={group()} />
}

function group_visible_rows(workspace: Workspace, group: IssueGroup): readonly Issue[] {
    assert(group.issues.length <= ISSUE_COUNT_MAX)
    assert(group.status.length > 0)

    return group_rows(group, workspace.state.groups_shown[group.status])
}

function is_group_open(workspace: Workspace, group: IssueGroup): boolean {
    assert(group.status.length > 0)
    assert(workspace.state.groups_collapsed.length <= workspace.groups().length)

    return !workspace.state.groups_collapsed.includes(group.status)
}

function is_list_empty(workspace: Workspace): boolean {
    assert(workspace.state.issues.length <= ISSUE_COUNT_MAX)
    assert(workspace.state.filter.length <= INPUT_LENGTH_MAX)

    if (!workspace.state.is_ready) return false

    return workspace.groups().every((group) => group.issues.length === 0)
}

function issue_key(issue: Issue): string {
    assert(issue.key.length > 0)
    assert(issue.number >= 1)

    return issue.key
}

function IssueGroupView(properties: IssueGroupProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const binding: GroupBinding = { properties, workspace }

    assert(workspace instanceof Workspace)

    return (
        <Show when={properties.group.issues.length > 0}>
            <section class="group">
                <button
                    aria-expanded={aria_boolean(is_group_open(workspace, properties.group))}
                    class="group-header"
                    onClick={[group_click, binding]}
                    type="button"
                >
                    <span aria-hidden="true" class="group-chevron" />
                    <span
                        aria-hidden="true"
                        class="icon-status"
                        data-status={properties.group.status}
                    />
                    <span class="group-title">{STATUS_TITLES[properties.group.status]}</span>
                    <span class="group-count">{properties.group.issues.length}</span>
                </button>
                <Show when={is_group_open(workspace, properties.group)}>
                    <For each={group_visible_rows(workspace, properties.group)} keyed={issue_key}>
                        {issue_row_render}
                    </For>
                    <Show when={group_hidden_count(workspace, properties.group) > 0}>
                        <button
                            class="group-more"
                            onClick={[group_more_click, binding]}
                            type="button"
                        >
                            {group_more_text(workspace, properties.group)}
                        </button>
                    </Show>
                </Show>
            </section>
        </Show>
    )
}

function label_close_click(workspace: Workspace, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(workspace.state.is_ready)

    workspace.label_select(undefined)
}

function label_open_render(name: Accessor<LabelName>): JSX.Element {
    return <LabelOpen name={name()} />
}

function LabelOpen(properties: LabelOpenProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    return (
        <button
            aria-label={`Close the label ${properties.name}`}
            class="label-open"
            onClick={[label_close_click, workspace]}
            type="button"
        >
            {label_chip_render(properties.name)}
        </button>
    )
}

function list_empty_text(workspace: Workspace): string {
    assert(workspace.state.is_ready)
    assert(workspace.state.filter.length <= INPUT_LENGTH_MAX)

    const { filter, label } = workspace.state

    if (filter.length > 0) return `No issues match "${filter}".`
    if (label !== undefined) return `No issues here carry the label ${label}.`
    if (workspace.state.projects.length === 0) return 'No projects yet. Create one in the sidebar.'

    return 'No open issues. Press C to create one.'
}

function list_title(workspace: Workspace): string {
    assert(workspace.state.projects.length <= PROJECT_COUNT_MAX)
    assert(workspace.state.issues.length <= ISSUE_COUNT_MAX)

    const key = workspace.state.project

    if (key === undefined) return 'All issues'

    return workspace.state.projects.find((project) => project.key === key)?.name ?? key
}

function row_reveal(key: IssueKey | undefined): void {
    assert(key === undefined || key.length > 0)

    if (key === undefined) return

    const row = globalThis.document.querySelector(`.row[data-key="${CSS.escape(key)}"]`)

    row?.scrollIntoView({ block: 'nearest' })
}
