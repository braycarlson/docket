import { createSignal, For, Show, useContext } from 'solid-js'
import type { Accessor, Setter } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { aria_boolean } from './aria'
import { inactive_collapsed_save, is_inactive_collapsed_initial } from './inactive_collapsed'
import type { InactiveSection } from './inactive_collapsed'


export interface InactiveState {
    readonly collapsed: Accessor<boolean>
    readonly section: InactiveSection
    readonly set_collapsed: Setter<boolean>
}

interface SidebarInactiveProperties<Item> {
    readonly children: (item: Item) => JSX.Element
    readonly count: number
    readonly state: InactiveState
    readonly visible: readonly Item[]
}

interface InactiveBinding<Item> {
    readonly properties: SidebarInactiveProperties<Item>
    readonly workspace: Workspace
}


export function inactive_state(section: InactiveSection): InactiveState {
    assert(section.length > 0)

    const [collapsed, set_collapsed] = createSignal(is_inactive_collapsed_initial(section))

    assert(typeof set_collapsed === 'function')

    return { collapsed, section, set_collapsed }
}

export function SidebarInactive<Item>(properties: SidebarInactiveProperties<Item>): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    const binding: InactiveBinding<Item> = { properties, workspace }

    return (
        <Show when={properties.count > 0}>
            <button
                aria-expanded={aria_boolean(!properties.state.collapsed())}
                class="sidebar-heading sidebar-toggle"
                onClick={[inactive_click, binding]}
                type="button"
            >
                <span>{`Inactive ${properties.state.section}`}</span>
                <span class="sidebar-count">{properties.count}</span>
                <span aria-hidden="true" class="sidebar-chevron" />
            </button>
            <For each={properties.visible}>{properties.children}</For>
        </Show>
    )
}

function inactive_click<Item>(binding: InactiveBinding<Item>, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(binding.workspace.state.is_ready)

    const { collapsed, section, set_collapsed } = binding.properties.state
    const is_collapsed = !collapsed()

    set_collapsed(is_collapsed)

    const problem = inactive_collapsed_save(section, is_collapsed)

    if (problem !== undefined) binding.workspace.toast_show(problem)
}
