import { For, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { PROJECT_COUNT_MAX } from '../domain/limits'
import { inactive_visible, project_position } from '../domain/project_order'
import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { inactive_state, SidebarInactive } from './sidebar_inactive'
import { SidebarLabels } from './sidebar_labels'
import type { Project } from '../domain/issue'


interface SidebarProjectProperties {
    readonly project: Project
}

interface ProjectBinding {
    readonly properties: SidebarProjectProperties
    readonly workspace: Workspace
}


const PROJECT_HINT_COUNT_MAX = 9


export function Sidebar(): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const inactive = inactive_state('projects')

    assert(workspace instanceof Workspace)

    return (
        <nav aria-label="Projects and labels" class="sidebar">
            <div class="sidebar-projects">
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
                <button
                    class="sidebar-action"
                    onClick={[project_dialog_open, workspace]}
                    type="button"
                >
                    New project
                </button>
                <SidebarInactive
                    count={workspace.project_sections().inactive.length}
                    state={inactive}
                    visible={projects_visible(workspace, inactive.collapsed())}
                >
                    {sidebar_project_render}
                </SidebarInactive>
            </div>
            <div class="sidebar-labels">
                <SidebarLabels />
                <button class="sidebar-help" onClick={[help_open, workspace]} type="button">
                    <span>Keyboard shortcuts</span>
                    <kbd>?</kbd>
                </button>
            </div>
        </nav>
    )
}

function help_open(workspace: Workspace, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(workspace.state.is_ready)

    workspace.dialog_open('help')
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

function projects_visible(workspace: Workspace, is_collapsed: boolean): readonly Project[] {
    assert(typeof is_collapsed === 'boolean')
    assert(workspace.state.projects.length <= PROJECT_COUNT_MAX)

    return inactive_visible(workspace.project_sections(), workspace.state.project, is_collapsed)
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
