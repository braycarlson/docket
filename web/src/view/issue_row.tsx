import { For, useContext } from 'solid-js'
import type { Accessor } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { estimate_format } from '../domain/estimate'
import { PRIORITY_TITLES, STATUS_TITLES } from '../domain/issue'
import { time_long, time_short } from '../domain/time_text'
import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { aria_boolean } from './aria'
import type { Issue, LabelName } from '../domain/issue'
import type { PickerKind } from '../workspace/workspace_state'


interface IssueRowProperties {
    readonly issue: Issue
}

interface LabelChipProperties {
    readonly name: LabelName
}

interface RowBinding {
    readonly properties: IssueRowProperties
    readonly workspace: Workspace
}

interface RowLabelBinding {
    readonly properties: LabelChipProperties
    readonly workspace: Workspace
}

interface RowPickerBinding {
    readonly kind: PickerKind
    readonly row: RowBinding
}


export function estimate_text(minutes: number | undefined): string {
    assert(minutes === undefined || Number.isSafeInteger(minutes))

    if (minutes === undefined) return ''

    assert(minutes > 0)

    return estimate_format(minutes)
}

export function issue_row_render(issue: Accessor<Issue>): JSX.Element {
    return <IssueRow issue={issue()} />
}

export function label_chip_render(name: LabelName): JSX.Element {
    return <LabelChip name={name} />
}

function IssueRow(properties: IssueRowProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const row: RowBinding = { properties, workspace }

    assert(workspace instanceof Workspace)

    return (
        <div
            aria-current={aria_boolean(is_row_selected(workspace, properties.issue))}
            class={['row', { 'is-selected': is_row_selected(workspace, properties.issue) }]}
            data-key={properties.issue.key}
            onClick={[row_click, row]}
            onMouseDown={row_mouse_down}
        >
            <button
                aria-label={`Priority: ${PRIORITY_TITLES[properties.issue.priority]}`}
                class="row-icon"
                onClick={[row_picker_click, { kind: 'priority', row }]}
                type="button"
            >
                <span
                    aria-hidden="true"
                    class="icon-priority"
                    data-priority={properties.issue.priority}
                />
            </button>
            <span class="row-key">{properties.issue.key}</span>
            <button
                aria-label={`Status: ${STATUS_TITLES[properties.issue.status]}`}
                class="row-icon"
                onClick={[row_picker_click, { kind: 'status', row }]}
                type="button"
            >
                <span
                    aria-hidden="true"
                    class="icon-status"
                    data-status={properties.issue.status}
                />
            </button>
            <span class="row-body">
                <span class="row-title">{properties.issue.title}</span>
                <span class="row-labels" title={properties.issue.labels.join(', ')}>
                    <For each={properties.issue.labels}>{row_label_render}</For>
                </span>
                <span class="row-estimate">{estimate_text(properties.issue.estimate_minutes)}</span>
                <time class="row-date" title={row_date_title(properties.issue)}>
                    {time_short({
                        moment_ms: row_moment(properties.issue),
                        now_ms: workspace.state.now_ms,
                    })}
                </time>
            </span>
        </div>
    )
}

function LabelChip(properties: LabelChipProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    return (
        <span class="chip">
            <span
                aria-hidden="true"
                class="chip-dot"
                data-hue={workspace.label_hues().get(properties.name)}
            />
            <span>{properties.name}</span>
        </span>
    )
}

function RowLabel(properties: LabelChipProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    const binding: RowLabelBinding = { properties, workspace }

    return (
        <button
            aria-label={`Label: ${properties.name}`}
            class="row-label"
            onClick={[row_label_click, binding]}
            type="button"
        >
            <LabelChip name={properties.name} />
        </button>
    )
}

function is_row_selected(workspace: Workspace, issue: Issue): boolean {
    assert(issue.key.length > 0)
    assert(workspace.state.issues.length > 0)

    return workspace.state.issue_selected === issue.key
}

function row_click(row: RowBinding, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(row.workspace.state.is_ready)

    row.workspace.issue_toggle(row.properties.issue.key)
}

function row_date_title(issue: Issue): string {
    assert(issue.key.length > 0)
    assert(issue.updated_ms >= issue.created_ms)

    if (issue.closed_ms === undefined) return `Updated ${time_long(issue.updated_ms)}`

    return `Closed ${time_long(issue.closed_ms)}`
}

function row_label_click(binding: RowLabelBinding, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(binding.workspace.state.is_ready)

    event.stopPropagation()

    if (!binding.workspace.label_hues().has(binding.properties.name)) return

    binding.workspace.label_select(binding.properties.name)
}

function row_label_render(name: LabelName): JSX.Element {
    return <RowLabel name={name} />
}

function row_moment(issue: Issue): number {
    assert(issue.key.length > 0)
    assert(issue.updated_ms >= issue.created_ms)

    return issue.closed_ms ?? issue.updated_ms
}

function row_mouse_down(event: MouseEvent): void {
    assert(event.type === 'mousedown')
    assert(event.detail >= 0)

    if (event.detail > 1) {
        event.preventDefault()
    }
}

function row_picker_click(binding: RowPickerBinding, event: MouseEvent): void {
    assert(event.currentTarget instanceof HTMLElement)
    assert(binding.row.workspace.state.is_ready)

    event.stopPropagation()

    const bounds = event.currentTarget.getBoundingClientRect()
    const { key } = binding.row.properties.issue

    binding.row.workspace.issue_select(key)
    binding.row.workspace.picker_open({
        anchor: { left: bounds.left, top: bounds.bottom },
        issue: key,
        kind: binding.kind,
    })
}
