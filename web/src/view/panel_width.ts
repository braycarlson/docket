import { assert } from '../lib/assert'
import { storage_read, storage_write } from '../lib/storage'


export interface PanelBounds {
    readonly max: number
    readonly min: number
    readonly now: number
}


export const PANEL_WIDTH_MAX = 9999
export const PANEL_WIDTH_STEP = 32
export const PANEL_WIDTH_TEXT_LENGTH_MAX = String(PANEL_WIDTH_MAX).length

const MESSAGE_BLOCKED = 'Site storage is blocked, so docket cannot keep the panel width.'
const MESSAGE_FULL = 'Site storage is full, so docket cannot keep the panel width.'
const STORAGE_KEY = 'docket.panel.width'

const KEY_STEPS: Readonly<Record<string, number>> = Object.freeze({
    ArrowLeft: PANEL_WIDTH_STEP,
    ArrowRight: -PANEL_WIDTH_STEP,
    End: Infinity,
    Home: -Infinity,
})


export function panel_width_clamp(width: number, bounds: PanelBounds): number {
    assert(!Number.isNaN(width))
    assert(bounds.min <= bounds.max)

    const clamped = Math.min(bounds.max, Math.max(bounds.min, Math.round(width)))

    assert(clamped >= bounds.min)
    assert(clamped <= bounds.max)

    return clamped
}

export function panel_width_format(width: number): string {
    assert(Number.isSafeInteger(width))
    assert(width >= 1)
    assert(width <= PANEL_WIDTH_MAX)

    return String(width)
}

export function panel_width_key(key: string, bounds: PanelBounds): number | undefined {
    assert(key.length > 0)
    assert(bounds.min <= bounds.max)

    if (!Object.hasOwn(KEY_STEPS, key)) return undefined

    const step = KEY_STEPS[key]

    assert(step !== undefined)

    const width = panel_width_clamp(bounds.now + step, bounds)

    assert(width >= bounds.min)
    assert(width <= bounds.max)

    return width
}

export function panel_width_load(): number | undefined {
    const text = storage_read(STORAGE_KEY, PANEL_WIDTH_TEXT_LENGTH_MAX)

    if (text === undefined) return undefined

    const width = panel_width_parse(text)

    assert(width === undefined || width <= PANEL_WIDTH_MAX)

    return width
}

export function panel_width_parse(text: string): number | undefined {
    assert(text.length <= PANEL_WIDTH_TEXT_LENGTH_MAX)

    const width = Number(text)

    if (!Number.isSafeInteger(width)) return undefined
    if (String(width) !== text) return undefined
    if (width < 1) return undefined

    assert(width <= PANEL_WIDTH_MAX)
    assert(panel_width_format(width) === text)

    return width
}

export function panel_width_save(width: number | undefined): string | undefined {
    assert(width === undefined || Number.isSafeInteger(width))
    assert(width === undefined || width <= PANEL_WIDTH_MAX)

    const text = panel_width_text(width)
    const problem = storage_write(STORAGE_KEY, text)

    if (problem === 'blocked') return MESSAGE_BLOCKED
    if (problem === 'full') return MESSAGE_FULL

    return undefined
}

function panel_width_text(width: number | undefined): string | undefined {
    assert(width === undefined || Number.isSafeInteger(width))
    assert(width === undefined || width <= PANEL_WIDTH_MAX)

    if (width === undefined) return undefined

    return panel_width_format(width)
}
