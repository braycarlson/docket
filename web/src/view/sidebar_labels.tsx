import { For, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { labels_inactive_visible } from '../domain/label_order'
import { LABEL_COUNT_MAX } from '../domain/limits'
import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { aria_boolean } from './aria'
import { inactive_state, SidebarInactive } from './sidebar_inactive'
import type { Label } from '../domain/issue'


interface SidebarLabelProperties {
    readonly label: Label
}

interface LabelBinding {
    readonly properties: SidebarLabelProperties
    readonly workspace: Workspace
}


export function SidebarLabels(): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const inactive = inactive_state('labels')

    assert(workspace instanceof Workspace)

    return (
        <>
            <div class="sidebar-heading">Labels</div>
            <For each={workspace.label_sections().active}>{sidebar_label_render}</For>
            <button class="sidebar-action" onClick={[label_dialog_open, workspace]} type="button">
                New label
            </button>
            <SidebarInactive
                count={workspace.label_sections().inactive.length}
                state={inactive}
                visible={labels_visible(workspace, inactive.collapsed())}
            >
                {sidebar_label_render}
            </SidebarInactive>
        </>
    )
}

function is_label_current(workspace: Workspace, properties: SidebarLabelProperties): boolean {
    assert(properties.label.name.length > 0)
    assert(workspace.state.labels.length > 0)

    return workspace.state.label === properties.label.name
}

function label_click(binding: LabelBinding, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(binding.workspace.state.is_ready)

    if (is_label_current(binding.workspace, binding.properties)) {
        binding.workspace.label_select(undefined)
    } else {
        binding.workspace.label_select(binding.properties.label.name)
    }
}

function label_count(workspace: Workspace, label: Label): number {
    assert(label.name.length > 0)

    const count = workspace.label_counts().get(label.name) ?? 0

    assert(count >= 0)

    return count
}

function label_dialog_open(workspace: Workspace, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(workspace.state.labels.length <= LABEL_COUNT_MAX)

    workspace.dialog_open('label')
}

function labels_visible(workspace: Workspace, is_collapsed: boolean): readonly Label[] {
    assert(typeof is_collapsed === 'boolean')
    assert(workspace.state.labels.length <= LABEL_COUNT_MAX)

    return labels_inactive_visible(
        workspace.label_sections(),
        workspace.state.label,
        is_collapsed,
    )
}

function sidebar_label_render(label: Label): JSX.Element {
    return <SidebarLabel label={label} />
}

function SidebarLabel(properties: SidebarLabelProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    const binding: LabelBinding = { properties, workspace }

    return (
        <button
            aria-pressed={aria_boolean(is_label_current(workspace, properties))}
            class={['sidebar-item', { 'is-active': is_label_current(workspace, properties) }]}
            onClick={[label_click, binding]}
            type="button"
        >
            <span aria-hidden="true" class="chip-dot" data-hue={properties.label.hue} />
            <span class="sidebar-label">{properties.label.name}</span>
            <span class="sidebar-count">{label_count(workspace, properties.label)}</span>
            <span class="sidebar-hint" />
        </button>
    )
}
