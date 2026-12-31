import { createEffect, createSignal, useContext } from 'solid-js'
import type { Accessor, Setter } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { assert } from '../lib/assert'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { panel_width_clamp, panel_width_key, panel_width_save } from './panel_width'
import { separator_reference } from './reference'
import type { PanelBounds } from './panel_width'


interface PanelHandleProperties {
    readonly controls: string
    readonly set_width: Setter<number | undefined>
}

interface PanelDrag {
    readonly bounds: PanelBounds
    readonly origin_x: number
    readonly pointer_id: number
    readonly width: number | undefined
}

interface HandleBinding {
    readonly drag: Accessor<PanelDrag | undefined>
    readonly properties: PanelHandleProperties
    readonly set_bounds: Setter<PanelBounds | undefined>
    readonly set_drag: Setter<PanelDrag | undefined>
    readonly workspace: Workspace
}

interface WidthRequest {
    readonly binding: HandleBinding
    readonly width: number | undefined
}


const CLASS_RESIZING = 'is-resizing'
const UNIT_PIXELS = 'px'


export function PanelHandle(properties: PanelHandleProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const [bounds, set_bounds] = createSignal<PanelBounds>()
    const [drag, set_drag] = createSignal<PanelDrag>()
    const [element, set_element] = createSignal<HTMLDivElement>()

    assert(workspace instanceof Workspace)

    const binding: HandleBinding = { drag, properties, set_bounds, set_drag, workspace }

    createEffect(() => element(), bounds_observe.bind(undefined, binding))
    createEffect(() => drag() !== undefined, resizing_mark)

    return (
        <div
            aria-controls={properties.controls}
            aria-label="Panel width"
            aria-orientation="vertical"
            aria-valuemax={bounds()?.max}
            aria-valuemin={bounds()?.min}
            aria-valuenow={bounds()?.now}
            class={['panel-handle', { 'is-active': drag() !== undefined }]}
            onDblClick={[handle_reset, binding]}
            onKeyDown={[handle_key, binding]}
            onLostPointerCapture={[handle_release, binding]}
            onMouseDown={handle_press}
            onPointerDown={[handle_grab, binding]}
            onPointerMove={[handle_move, binding]}
            ref={separator_reference(set_element)}
            role="separator"
            tabindex="0"
        />
    )
}

function bounds_observe(
    binding: HandleBinding,
    handle: HTMLDivElement | undefined,
): (() => void) | undefined {
    assert(typeof binding.set_bounds === 'function')
    assert(handle === undefined || handle.isConnected)

    if (handle === undefined) return undefined

    const panel = panel_of(handle)
    const app = panel.parentElement

    assert(app !== null, 'the issue panel sits outside the app grid')

    const observer = new ResizeObserver(bounds_refresh.bind(undefined, binding, handle))

    observer.observe(panel)
    observer.observe(app)

    return observer.disconnect.bind(observer)
}

function bounds_refresh(binding: HandleBinding, handle: HTMLDivElement): void {
    assert(typeof binding.set_bounds === 'function')
    assert(handle.isConnected)

    if (!handle.checkVisibility()) return

    binding.set_bounds(panel_bounds(panel_of(handle)))
}

function handle_grab(binding: HandleBinding, event: PointerEvent): void {
    assert(binding.workspace.state.is_open)
    assert(event.type === 'pointerdown')
    assert(event.currentTarget instanceof HTMLDivElement)

    if (event.button !== 0) return
    if (!event.isPrimary) return

    const handle = event.currentTarget

    const drag: PanelDrag = {
        bounds: panel_bounds(panel_of(handle)),
        origin_x: event.clientX,
        pointer_id: event.pointerId,
        width: undefined,
    }

    handle.setPointerCapture(event.pointerId)
    binding.set_drag(drag)
}

function handle_key(binding: HandleBinding, event: KeyboardEvent): void {
    assert(binding.workspace.state.is_open)
    assert(event.type === 'keydown')
    assert(event.currentTarget instanceof HTMLDivElement)

    if (event.altKey) return
    if (event.ctrlKey) return
    if (event.metaKey) return

    const width = panel_width_key(event.key, panel_bounds(panel_of(event.currentTarget)))

    if (width === undefined) return

    event.preventDefault()
    binding.properties.set_width(width)
    width_save({ binding, width })
}

function handle_move(binding: HandleBinding, event: PointerEvent): void {
    assert(binding.workspace.state.is_open)
    assert(event.type === 'pointermove')
    assert(Number.isFinite(event.clientX))

    const drag = binding.drag()

    if (drag === undefined) return
    if (drag.pointer_id !== event.pointerId) return

    const width = panel_width_clamp(drag.bounds.now + drag.origin_x - event.clientX, drag.bounds)

    binding.set_drag({ ...drag, width })
    binding.properties.set_width(width)
}

function handle_press(event: MouseEvent): void {
    assert(event.type === 'mousedown')
    assert(event.currentTarget instanceof HTMLDivElement)

    event.preventDefault()
}

function handle_release(binding: HandleBinding, event: PointerEvent): void {
    assert(binding.workspace.state.is_open)
    assert(event.type === 'lostpointercapture')
    assert(Number.isSafeInteger(event.pointerId))

    const drag = binding.drag()

    if (drag === undefined) return
    if (drag.pointer_id !== event.pointerId) return

    binding.set_drag(undefined)

    if (drag.width !== undefined) width_save({ binding, width: drag.width })
}

function handle_reset(binding: HandleBinding, event: MouseEvent): void {
    assert(binding.workspace.state.is_open)
    assert(event.type === 'dblclick')
    assert(event.currentTarget instanceof HTMLDivElement)

    binding.properties.set_width(undefined)
    width_save({ binding, width: undefined })
}

function panel_bounds(panel: HTMLElement): PanelBounds {
    assert(panel.isConnected)
    assert(panel.offsetWidth > 0)

    const style = globalThis.getComputedStyle(panel)
    const min = Math.round(pixels_parse(style.minInlineSize))
    const max = Math.max(min, Math.round(pixels_parse(style.maxInlineSize)))

    return { max, min, now: Math.min(max, Math.max(min, panel.offsetWidth)) }
}

function panel_of(handle: HTMLDivElement): HTMLElement {
    assert(handle.classList.contains('panel-handle'))

    const panel = handle.parentElement

    assert(panel !== null, 'the panel handle sits outside the panel')
    assert(panel.classList.contains('panel'))

    return panel
}

function pixels_parse(text: string): number {
    assert(text.endsWith(UNIT_PIXELS), `the panel width ${text} is not a length in pixels`)

    const pixels = Number(text.slice(0, -UNIT_PIXELS.length))

    assert(Number.isFinite(pixels), `the panel width ${text} is not a number of pixels`)

    return pixels
}

function resizing_clear(root: HTMLElement): void {
    assert(root.classList.contains(CLASS_RESIZING))
    assert(root === globalThis.document.documentElement)

    root.classList.remove(CLASS_RESIZING)
}

function resizing_mark(is_resizing: boolean): (() => void) | undefined {
    assert(typeof is_resizing === 'boolean')

    if (!is_resizing) return undefined

    const root = globalThis.document.documentElement

    root.classList.add(CLASS_RESIZING)

    return resizing_clear.bind(undefined, root)
}

function width_save(request: WidthRequest): void {
    assert(request.binding.workspace.state.is_ready)
    assert(request.width === undefined || request.width > 0)

    const { binding, width } = request
    const problem = panel_width_save(width)

    if (problem !== undefined) binding.workspace.toast_show(problem)
}
