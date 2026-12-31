import { For, Show, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { labels_sorted } from '../domain/label_order'
import { LABEL_COUNT_MAX } from '../domain/limits'
import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import type { Label, LabelName } from '../domain/issue'


const FIELD_LABEL = 'label'


export function LabelOptions(): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    return (
        <Show when={workspace.state.labels.length > 0}>
            <fieldset aria-label="Labels" class="form-labels">
                <For each={labels_sorted(workspace.state.labels)}>{label_option_render}</For>
            </fieldset>
        </Show>
    )
}

export function labels_checked(labels: readonly Label[], data: FormData): readonly LabelName[] {
    assert(labels.length <= LABEL_COUNT_MAX)
    assert(data.getAll(FIELD_LABEL).length <= LABEL_COUNT_MAX)

    const checked = new Set(data.getAll(FIELD_LABEL))

    return labels.map((label) => label.name).filter((name) => checked.has(name))
}

function label_option_render(label: Label): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    return (
        <label class="chip chip-option">
            <input
                class="chip-check"
                defaultChecked={workspace.state.label === label.name}
                name={FIELD_LABEL}
                type="checkbox"
                value={label.name}
            />
            <span aria-hidden="true" class="chip-dot" data-hue={label.hue} />
            <span>{label.name}</span>
        </label>
    )
}
