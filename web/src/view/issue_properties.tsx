import { For, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { PRIORITY_TITLES, STATUS_TITLES } from '../domain/issue'
import { ISSUE_COUNT_MAX } from '../domain/limits'
import { time_long } from '../domain/time_text'
import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { estimate_text, label_chip_render } from './issue_row'
import type { Issue } from '../domain/issue'
import type { PickerKind } from '../workspace/workspace_state'


interface IssuePropertiesProperties {
    readonly issue: Issue
}

interface PropertyBinding {
    readonly kind: PickerKind
    readonly properties: IssuePropertiesProperties
    readonly workspace: Workspace
}


const EMPTY = 'None'


export function IssueProperties(properties: IssuePropertiesProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    const status: PropertyBinding = { kind: 'status', properties, workspace }
    const priority: PropertyBinding = { kind: 'priority', properties, workspace }
    const estimate: PropertyBinding = { kind: 'estimate', properties, workspace }
    const labels: PropertyBinding = { kind: 'labels', properties, workspace }

    return (
        <dl class="properties">
            <dt>Status</dt>
            <dd>
                <button class="property" onClick={[property_click, status]} type="button">
                    <span
                        aria-hidden="true"
                        class="icon-status"
                        data-status={properties.issue.status}
                    />
                    <span>{STATUS_TITLES[properties.issue.status]}</span>
                </button>
            </dd>
            <dt>Priority</dt>
            <dd>
                <button
                    class="property"
                    onClick={[property_click, priority]}
                    type="button"
                >
                    <span
                        aria-hidden="true"
                        class="icon-priority"
                        data-priority={properties.issue.priority}
                    />
                    <span>{PRIORITY_TITLES[properties.issue.priority]}</span>
                </button>
            </dd>
            <dt>Estimate</dt>
            <dd>
                <button
                    class="property"
                    onClick={[property_click, estimate]}
                    type="button"
                >
                    <span>{estimate_label(properties.issue.estimate_minutes)}</span>
                </button>
            </dd>
            <dt>Labels</dt>
            <dd>
                <button
                    class="property"
                    onClick={[property_click, labels]}
                    type="button"
                >
                    <span class="property-line" title={properties.issue.labels.join(', ')}>
                        <For each={properties.issue.labels} fallback={EMPTY}>
                            {label_chip_render}
                        </For>
                    </span>
                </button>
            </dd>
            <IssueRelations issue={properties.issue} />
        </dl>
    )
}

function blockers_label(issue: Issue): string {
    assert(issue.key.length > 0)
    assert(!issue.blocked_by.includes(issue.key))

    if (issue.blocked_by.length === 0) return EMPTY

    return issue.blocked_by.join(', ')
}

function estimate_label(minutes: number | undefined): string {
    assert(minutes === undefined || minutes > 0)

    if (minutes === undefined) return EMPTY

    return estimate_text(minutes)
}

function IssueRelations(properties: IssuePropertiesProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    const parent: PropertyBinding = { kind: 'parent', properties, workspace }
    const blockers: PropertyBinding = { kind: 'blockers', properties, workspace }

    return (
        <>
            <dt>Parent</dt>
            <dd>
                <button
                    class="property"
                    onClick={[property_click, parent]}
                    type="button"
                >
                    <span>{properties.issue.parent ?? EMPTY}</span>
                </button>
            </dd>
            <dt>Blocked by</dt>
            <dd>
                <button
                    class="property"
                    onClick={[property_click, blockers]}
                    type="button"
                >
                    <span class="property-line" title={properties.issue.blocked_by.join(', ')}>
                        {blockers_label(properties.issue)}
                    </span>
                </button>
            </dd>
            <dt>Created</dt>
            <dd class="property-text">{time_long(properties.issue.created_ms)}</dd>
            <dt>Updated</dt>
            <dd class="property-text">{time_long(properties.issue.updated_ms)}</dd>
        </>
    )
}

function property_click(binding: PropertyBinding, event: MouseEvent): void {
    assert(event.currentTarget instanceof HTMLElement)
    assert(binding.workspace.state.issues.length <= ISSUE_COUNT_MAX)

    const bounds = event.currentTarget.getBoundingClientRect()

    binding.workspace.picker_open({
        anchor: { left: bounds.left, top: bounds.bottom },
        issue: binding.properties.issue.key,
        kind: binding.kind,
    })
}
