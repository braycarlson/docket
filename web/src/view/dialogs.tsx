import { Match, Show, Switch, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { IssueCreate } from './issue_create'
import { LabelCreate } from './label_create'
import { LabelDelete } from './label_delete'
import { Picker } from './picker'
import { ProjectCreate } from './project_create'
import { ProjectDelete } from './project_delete'
import { ShortcutHelp } from './shortcut_help'


export function Dialogs(): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    return (
        <>
            <Show when={workspace.state.picker !== undefined}>
                <Picker />
            </Show>
            <Switch>
                <Match when={workspace.state.dialog === 'create'}>
                    <IssueCreate />
                </Match>
                <Match when={workspace.state.dialog === 'label'}>
                    <LabelCreate />
                </Match>
                <Match when={workspace.state.dialog === 'label_delete'}>
                    <LabelDelete />
                </Match>
                <Match when={workspace.state.dialog === 'project'}>
                    <ProjectCreate />
                </Match>
                <Match when={workspace.state.dialog === 'project_delete'}>
                    <ProjectDelete />
                </Match>
                <Match when={workspace.state.dialog === 'help'}>
                    <ShortcutHelp />
                </Match>
            </Switch>
        </>
    )
}
