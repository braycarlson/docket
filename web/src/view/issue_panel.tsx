import { createEffect, createSignal, Show, useContext } from 'solid-js'
import type { Accessor } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { TITLE_LENGTH_MAX } from '../domain/limits'
import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { draft_input, draft_key, draft_leave } from './draft'
import { IssueActivity } from './issue_activity'
import { IssueDescription } from './issue_description'
import { IssueProperties } from './issue_properties'
import { PanelHandle } from './panel_handle'
import { panel_width_load } from './panel_width'
import { scroller_reference } from './reference'
import { scroll_reset } from './scroll_reset'
import type { Issue } from '../domain/issue'
import type { DraftBinding } from './draft'


interface PanelBodyProperties {
    readonly issue: Issue
}


const PANEL_ID = 'issue-panel'


export function IssuePanel(): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const [scroller, set_scroller] = createSignal<HTMLDivElement>()
    const [width, set_width] = createSignal(panel_width_load())

    assert(workspace instanceof Workspace)

    createEffect(() => ({ element: scroller(), key: workspace.state.issue_selected }), scroll_reset)

    return (
        <aside aria-label="Issue" class="panel" id={PANEL_ID} style={panel_style(width())}>
            <PanelHandle controls={PANEL_ID} set_width={set_width} />
            <div class="panel-scroll" ref={scroller_reference(set_scroller)}>
                <Show when={workspace.issue_current()}>{panel_render}</Show>
            </div>
        </aside>
    )
}

function panel_close(workspace: Workspace, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(workspace.state.is_open)

    workspace.issue_close()
}

function panel_render(issue: Accessor<Issue>): JSX.Element {
    return <PanelBody issue={issue()} />
}

function panel_style(width: number | undefined): JSX.CSSProperties | undefined {
    assert(width === undefined || Number.isSafeInteger(width))
    assert(width === undefined || width > 0)

    if (width === undefined) return undefined

    return { '--panel-width': `${String(width)}px` }
}

function PanelBody(properties: PanelBodyProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const [title, set_title] = createSignal(() => properties.issue.title)

    assert(workspace instanceof Workspace)

    const title_binding: DraftBinding = {
        draft: title,
        field: 'title',
        properties,
        set_draft: set_title,
        workspace,
    }

    return (
        <div class="panel-body">
            <header class="panel-header">
                <span class="panel-key">{properties.issue.key}</span>
                <button
                    aria-label="Close"
                    class="panel-close"
                    onClick={[panel_close, workspace]}
                    type="button"
                />
            </header>
            <input
                aria-label="Title"
                class="panel-title"
                maxlength={TITLE_LENGTH_MAX}
                onBlur={[draft_leave, title_binding]}
                onInput={[draft_input, title_binding]}
                onKeyDown={[draft_key, title_binding]}
                title={title()}
                value={title()}
            />
            <IssueDescription issue={properties.issue} />
            <IssueProperties issue={properties.issue} />
            <IssueActivity issue={properties.issue} />
        </div>
    )
}
