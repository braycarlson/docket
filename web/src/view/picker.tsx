import {
    createEffect,
    createMemo,
    createSignal,
    For,
    Match,
    Show,
    Switch,
    useContext,
} from 'solid-js'
import type { Accessor } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { INPUT_LENGTH_MAX } from '../domain/limits'
import { assert } from '../lib/assert'
import { picker_choose } from '../workspace/actions'
import { picker_options, picker_title } from '../workspace/picker_options'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { aria_boolean } from './aria'
import { modal_show } from './modal'
import { dialog_reference } from './reference'
import type { LabelHue, Priority, Status } from '../domain/issue'
import type { PickerIcon, PickerOption } from '../workspace/picker_options'
import type { PickerState } from '../workspace/workspace_state'


interface PickerOptionProperties {
    readonly index: number
    readonly option: PickerOption
}

interface OptionBinding {
    readonly properties: PickerOptionProperties
    readonly workspace: Workspace
}

interface PickerBinding {
    readonly options: Accessor<readonly PickerOption[]>
    readonly workspace: Workspace
}

interface PickerChoice {
    readonly highlight: number
    readonly key: string
    readonly options: readonly PickerOption[]
    readonly query: string
}

interface PickerIconProperties {
    readonly icon: PickerIcon
}


export function Picker(): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const [dialog, set_dialog] = createSignal<HTMLDialogElement>()
    const options = createMemo(() => picker_options_current(workspace))

    assert(workspace instanceof Workspace)

    const binding: PickerBinding = { options, workspace }

    createEffect(() => dialog(), modal_show)

    return (
        <dialog
            aria-label={picker_title(picker_state(workspace).kind)}
            class={['picker', { 'is-anchored': picker_state(workspace).anchor !== undefined }]}
            onCancel={[picker_cancel, workspace]}
            onClick={[picker_backdrop_click, workspace]}
            onKeyDown={[picker_key, binding]}
            ref={dialog_reference(set_dialog)}
            style={picker_position(picker_state(workspace))}
        >
            <input
                aria-label={picker_title(picker_state(workspace).kind)}
                autofocus
                class="picker-input"
                maxlength={INPUT_LENGTH_MAX}
                onInput={[picker_input, workspace]}
                placeholder={picker_title(picker_state(workspace).kind)}
                value={picker_state(workspace).query}
            />
            <ul class="picker-options" role="listbox">
                <For
                    each={options()}
                    fallback={<li class="picker-empty">No matches</li>}
                    keyed={option_key}
                >
                    {option_render}
                </For>
            </ul>
        </dialog>
    )
}

function is_option_highlighted(workspace: Workspace, properties: PickerOptionProperties): boolean {
    assert(properties.index >= 0)
    assert(properties.option.id.length > 0)

    return workspace.state.picker?.highlight === properties.index
}

function option_class(workspace: Workspace, properties: PickerOptionProperties): JSX.ClassValue {
    assert(properties.index >= 0)
    assert(workspace.state.picker !== undefined)

    return ['picker-option', { 'is-highlighted': is_option_highlighted(workspace, properties) }]
}

function option_click(binding: OptionBinding, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(binding.workspace.state.picker !== undefined)

    event.stopPropagation()
    picker_choose(binding.workspace, binding.properties.option.value)
}

function option_hover(binding: OptionBinding, event: MouseEvent): void {
    assert(event.type === 'mousemove')
    assert(binding.properties.index >= 0)

    if (binding.workspace.state.picker?.highlight === binding.properties.index) return

    binding.workspace.picker_highlight(binding.properties.index)
}

function option_key(option: PickerOption): string {
    assert(option.id.length > 0)
    assert(option.label.length > 0)

    return option.id
}

function option_render(option: Accessor<PickerOption>, index: Accessor<number>): JSX.Element {
    return <PickerOptionView index={index()} option={option()} />
}

function picker_backdrop_click(workspace: Workspace, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(workspace.state.picker !== undefined)

    if (event.target !== event.currentTarget) return

    workspace.picker_close()
}

function picker_cancel(workspace: Workspace, event: Event): void {
    assert(event.type === 'cancel')
    assert(workspace.state.picker !== undefined)

    event.preventDefault()
    workspace.picker_close()
}

function picker_input(workspace: Workspace, event: InputEvent): void {
    assert(event.currentTarget instanceof HTMLInputElement)
    assert(workspace.state.picker !== undefined)

    workspace.picker_query_set(event.currentTarget.value)
}

function picker_choice_index(choice: PickerChoice): number {
    assert(choice.key.length > 0)
    assert(choice.highlight >= 0)

    if (choice.key === 'Enter') return choice.highlight
    if (choice.query.length > 0) return -1

    return choice.options.findIndex((option) => option.hint === choice.key)
}

function picker_key(binding: PickerBinding, event: KeyboardEvent): void {
    assert(event.type === 'keydown')
    assert(binding.workspace.state.picker !== undefined)

    switch (event.key) {
        case 'ArrowDown': {
            event.preventDefault()
            picker_step(binding, 1)

            break
        }

        case 'ArrowUp': {
            event.preventDefault()
            picker_step(binding, -1)

            break
        }

        default: {
            picker_key_choose(binding, event)
        }
    }
}

function picker_key_choose(binding: PickerBinding, event: KeyboardEvent): void {
    assert(event.key.length > 0)
    assert(binding.workspace.state.picker !== undefined)

    const options = binding.options()
    const { highlight, query } = binding.workspace.state.picker
    const index = picker_choice_index({ highlight, key: event.key, options, query })
    const option = options[index]

    if (option === undefined) return

    event.preventDefault()
    picker_choose(binding.workspace, option.value)
}

function picker_options_current(workspace: Workspace): readonly PickerOption[] {
    assert(workspace.state.is_ready)
    assert(workspace.state.picker !== undefined)

    const { issue: key, kind, query } = workspace.state.picker
    const issue = workspace.state.issues.find((candidate) => candidate.key === key)

    return picker_options({
        issue,
        issues: workspace.state.issues,
        kind,
        label: workspace.state.label,
        labels: workspace.state.labels,
        project: workspace.state.project,
        projects: workspace.state.projects,
        query,
    })
}

function picker_position(picker: Readonly<PickerState>): JSX.CSSProperties | undefined {
    assert(picker.kind.length > 0)
    assert(picker.highlight >= 0)

    if (picker.anchor === undefined) return undefined

    return {
        '--picker-left': `${String(Math.round(picker.anchor.left))}px`,
        '--picker-top': `${String(Math.round(picker.anchor.top))}px`,
    }
}

function picker_step(binding: PickerBinding, step: number): void {
    assert(Math.abs(step) === 1)
    assert(binding.workspace.state.picker !== undefined)

    const count = Math.max(1, binding.options().length)
    const { highlight } = binding.workspace.state.picker

    binding.workspace.picker_highlight((highlight + step + count) % count)
}

function picker_state(workspace: Workspace): Readonly<PickerState> {
    const { picker } = workspace.state

    assert(picker !== undefined)
    assert(picker.query.length <= INPUT_LENGTH_MAX)

    return picker
}

function icon_hue(icon: PickerIcon): LabelHue | undefined {
    assert(icon.kind.length > 0)

    if (icon.kind !== 'label') return undefined

    return icon.hue
}

function icon_priority(icon: PickerIcon): Priority | undefined {
    assert(icon.kind.length > 0)

    if (icon.kind !== 'priority') return undefined

    return icon.priority
}

function icon_status(icon: PickerIcon): Status | undefined {
    assert(icon.kind.length > 0)

    if (icon.kind === 'issue') return icon.status
    if (icon.kind === 'status') return icon.status

    return undefined
}

function picker_icon_label(hue: Accessor<LabelHue>): JSX.Element {
    return <span aria-hidden="true" class="chip-dot" data-hue={hue()} />
}

function picker_icon_priority(priority: Accessor<Priority>): JSX.Element {
    return <span aria-hidden="true" class="icon-priority" data-priority={priority()} />
}

function picker_icon_status(status: Accessor<Status>): JSX.Element {
    return <span aria-hidden="true" class="icon-status" data-status={status()} />
}

function PickerIconView(properties: PickerIconProperties): JSX.Element {
    return (
        <Switch
            fallback={
                <span aria-hidden="true" class="picker-icon" data-kind={properties.icon.kind} />
            }
        >
            <Match when={icon_priority(properties.icon)}>{picker_icon_priority}</Match>
            <Match when={icon_status(properties.icon)}>{picker_icon_status}</Match>
            <Match when={icon_hue(properties.icon)}>{picker_icon_label}</Match>
        </Switch>
    )
}

function PickerOptionView(properties: PickerOptionProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    const binding: OptionBinding = { properties, workspace }

    return (
        <li
            aria-selected={aria_boolean(is_option_highlighted(workspace, properties))}
            class={option_class(workspace, properties)}
            onClick={[option_click, binding]}
            onMouseMove={[option_hover, binding]}
            role="option"
        >
            <PickerIconView icon={properties.option.icon} />
            <span class="picker-label">{properties.option.label}</span>
            <Show when={properties.option.is_checked}>
                <span aria-label="Selected" class="picker-check" />
            </Show>
            <kbd class="picker-hint">{properties.option.hint}</kbd>
        </li>
    )
}
