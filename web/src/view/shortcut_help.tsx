import { createEffect, createSignal, For, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { dialog_backdrop_click, dialog_cancel, modal_show } from './modal'
import { dialog_reference } from './reference'


interface Shortcut {
    readonly action: string
    readonly keys: string
}


const SHORTCUTS: readonly Shortcut[] = Object.freeze([
    { action: 'Search or run a command', keys: 'Ctrl K' },
    { action: 'Create an issue', keys: 'C' },
    { action: 'Filter the list', keys: '/' },
    { action: 'Move down or up', keys: 'J K' },
    { action: 'Open or close the issue', keys: 'Enter' },
    { action: 'Set priority', keys: 'P' },
    { action: 'Set status', keys: 'S' },
    { action: 'Set labels', keys: 'L' },
    { action: 'Set the estimate', keys: 'E' },
    { action: 'Set the parent', keys: 'R' },
    { action: 'Set blockers', keys: 'B' },
    { action: 'Switch project', keys: '1 to 9' },
    { action: 'Show all issues', keys: '0' },
    { action: 'Close', keys: 'Esc' },
])


export function ShortcutHelp(): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const [dialog, set_dialog] = createSignal<HTMLDialogElement>()

    assert(workspace instanceof Workspace)

    createEffect(() => dialog(), modal_show)

    return (
        <dialog
            aria-label="Keyboard shortcuts"
            class="modal modal-small"
            onCancel={[dialog_cancel, workspace]}
            onClick={[dialog_backdrop_click, workspace]}
            ref={dialog_reference(set_dialog)}
        >
            <div class="form">
                <header class="form-header">
                    <span class="form-heading">Keyboard shortcuts</span>
                </header>
                <dl class="shortcuts">
                    <For each={SHORTCUTS}>{shortcut_render}</For>
                </dl>
            </div>
        </dialog>
    )
}

function shortcut_render(shortcut: Shortcut): JSX.Element {
    assert(shortcut.action.length > 0)
    assert(shortcut.keys.length > 0)

    return (
        <>
            <dt>{shortcut.action}</dt>
            <dd>
                <kbd>{shortcut.keys}</kbd>
            </dd>
        </>
    )
}
