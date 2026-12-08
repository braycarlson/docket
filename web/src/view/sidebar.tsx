import { createSignal, For, Show, useContext } from 'solid-js'
import type { Accessor, Setter } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { PROJECT_COUNT_MAX } from '../domain/limits'
import { inactive_visible, project_position } from '../domain/project_order'
import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { aria_boolean } from './aria'
import { inactive_collapsed_save, is_inactive_collapsed_initial } from './inactive_collapsed'
import type { Project } from '../domain/issue'


interface SidebarProjectProperties {
    readonly project: Project
}

interface InactiveBinding {
    readonly collapsed: Accessor<boolean>
    readonly set_collapsed: Setter<boolean>
    readonly workspace: Workspace
}

interface ProjectBinding {
    readonly properties: SidebarProjectProperties
    readonly workspace: Workspace
}


const PROJECT_HINT_COUNT_MAX = 9


export function Sidebar(): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const [collapsed, set_collapsed] = createSignal(is_inactive_collapsed_initial())

    assert(workspace instanceof Workspace)

    const binding: InactiveBinding = { collapsed, set_collapsed, workspace }

    return (
        <nav aria-label="Projects" class="sidebar">
            <div class="sidebar-brand">
                <span aria-hidden="true" class="brand-mark" />
                <span class="brand-name">docket</span>
            </div>
            <button class="sidebar-search" onClick={[palette_open, workspace]} type="button">
                <span>Search or run</span>
                <kbd>Ctrl K</kbd>
            </button>
            <div class="sidebar-heading">Workspace</div>
            <button
                class={['sidebar-item', { 'is-active': workspace.state.project === undefined }]}
                onClick={[project_all_click, workspace]}
                type="button"
            >
                <span class="sidebar-mark sidebar-mark-all" />
                <span class="sidebar-label">All issues</span>
                <kbd class="sidebar-hint">0</kbd>
            </button>
            <div class="sidebar-heading">Projects</div>
            <For each={workspace.project_sections().active}>{sidebar_project_render}</For>
            <button class="sidebar-action" onClick={[project_dialog_open, workspace]} type="button">
                New project
            </button>
            <Show when={inactive_count(workspace) > 0}>
                <button
                    aria-expanded={aria_boolean(!collapsed())}
                    class="sidebar-heading sidebar-toggle"
                    onClick={[inactive_click, binding]}
                    type="button"
                >
                    <span>Inactive</span>
                    <span class="sidebar-count">{inactive_count(workspace)}</span>
                    <span aria-hidden="true" class="sidebar-chevron" />
                </button>
                <For each={inactive_projects(binding)}>{sidebar_project_render}</For>
            </Show>
            <button class="sidebar-help" onClick={[help_open, workspace]} type="button">
                <span>Keyboard shortcuts</span>
                <kbd>?</kbd>
            </button>
        </nav>
    )
}

function help_open(workspace: Workspace, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(workspace.state.is_ready)

    workspace.dialog_open('help')
}

function inactive_click(binding: InactiveBinding, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(binding.workspace.state.is_ready)

    const is_collapsed = !binding.collapsed()

    binding.set_collapsed(is_collapsed)

    const problem = inactive_collapsed_save(is_collapsed)

    if (problem !== undefined) binding.workspace.toast_show(problem)
}

function inactive_count(workspace: Workspace): number {
    assert(workspace.state.projects.length <= PROJECT_COUNT_MAX)

    const count = workspace.project_sections().inactive.length

    assert(count <= workspace.state.projects.length)

    return count
}

function inactive_projects(binding: InactiveBinding): readonly Project[] {
    assert(binding.workspace.state.projects.length <= PROJECT_COUNT_MAX)

    const sections = binding.workspace.project_sections()
    const current = binding.workspace.state.project

    return inactive_visible(sections, current, binding.collapsed())
}

function is_project_current(workspace: Workspace, properties: SidebarProjectProperties): boolean {
    assert(properties.project.key.length > 0)
    assert(workspace.state.projects.length > 0)

    return workspace.state.project === properties.project.key
}

function palette_open(workspace: Workspace, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(workspace.state.is_ready)

    workspace.picker_open({ anchor: undefined, issue: undefined, kind: 'palette' })
}

function project_all_click(workspace: Workspace, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(workspace.state.is_ready)

    workspace.project_select(undefined)
}

function project_click(binding: ProjectBinding, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(binding.workspace.state.is_ready)

    binding.workspace.project_select(binding.properties.project.key)
}

function project_count(workspace: Workspace, project: Project): number {
    assert(project.key.length > 0)

    const count = workspace.project_counts().get(project.key) ?? 0

    assert(count >= 0)

    return count
}

function project_dialog_open(workspace: Workspace, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(workspace.state.is_ready)

    workspace.dialog_open('project')
}

function project_hint(workspace: Workspace, project: Project): string {
    assert(project.key.length > 0)
    assert(workspace.state.projects.length <= PROJECT_COUNT_MAX)

    const position = project_position(workspace.project_sections(), project.key)

    if (position === undefined) return ''
    if (position >= PROJECT_HINT_COUNT_MAX) return ''

    return String(position + 1)
}

function sidebar_project_render(project: Project): JSX.Element {
    return <SidebarProject project={project} />
}

function SidebarProject(properties: SidebarProjectProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    const binding: ProjectBinding = { properties, workspace }

    return (
        <button
            class={['sidebar-item', { 'is-active': is_project_current(workspace, properties) }]}
            onClick={[project_click, binding]}
            type="button"
        >
            <span class="sidebar-mark" />
            <span class="sidebar-label">{properties.project.name}</span>
            <span class="sidebar-count">{project_count(workspace, properties.project)}</span>
            <kbd class="sidebar-hint">{project_hint(workspace, properties.project)}</kbd>
        </button>
    )
}
