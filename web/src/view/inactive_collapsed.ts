import { assert } from '../lib/assert'
import { storage_read, storage_write } from '../lib/storage'


export const INACTIVE_COLLAPSED_TEXT_LENGTH_MAX = String(false).length
export const IS_INACTIVE_COLLAPSED_DEFAULT = true

const STORAGE_KEY = 'docket.inactive.collapsed'

const MESSAGE_BLOCKED =
    'Site storage is blocked, so docket cannot keep whether inactive projects are shown.'

const MESSAGE_FULL =
    'Site storage is full, so docket cannot keep whether inactive projects are shown.'


export function inactive_collapsed_format(is_collapsed: boolean): string {
    assert(typeof is_collapsed === 'boolean')

    const text = String(is_collapsed)

    assert(text.length <= INACTIVE_COLLAPSED_TEXT_LENGTH_MAX)

    return text
}

export function inactive_collapsed_parse(text: string): boolean | undefined {
    assert(text.length <= INACTIVE_COLLAPSED_TEXT_LENGTH_MAX)
    assert(inactive_collapsed_format(true) !== inactive_collapsed_format(false))

    if (text === inactive_collapsed_format(true)) return true
    if (text === inactive_collapsed_format(false)) return false

    return undefined
}

export function inactive_collapsed_save(is_collapsed: boolean): string | undefined {
    assert(typeof is_collapsed === 'boolean')
    assert(STORAGE_KEY.length > 0)

    const problem = storage_write(STORAGE_KEY, inactive_collapsed_format(is_collapsed))

    if (problem === 'blocked') return MESSAGE_BLOCKED
    if (problem === 'full') return MESSAGE_FULL

    return undefined
}

export function is_inactive_collapsed_initial(): boolean {
    assert(STORAGE_KEY.length > 0)
    assert(INACTIVE_COLLAPSED_TEXT_LENGTH_MAX > 0)

    const text = storage_read(STORAGE_KEY, INACTIVE_COLLAPSED_TEXT_LENGTH_MAX)

    if (text === undefined) return IS_INACTIVE_COLLAPSED_DEFAULT

    return inactive_collapsed_parse(text) ?? IS_INACTIVE_COLLAPSED_DEFAULT
}
