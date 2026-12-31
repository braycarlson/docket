import { assert } from '../lib/assert'
import { storage_read, storage_write } from '../lib/storage'


export type InactiveSection = 'labels' | 'projects'


export const INACTIVE_COLLAPSED_TEXT_LENGTH_MAX = String(false).length
export const IS_INACTIVE_COLLAPSED_DEFAULT = true

export const STORAGE_KEYS: Readonly<Record<InactiveSection, string>> = Object.freeze({
    labels: 'docket.inactive.labels.collapsed',
    projects: 'docket.inactive.collapsed',
})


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

export function inactive_collapsed_save(
    section: InactiveSection,
    is_collapsed: boolean,
): string | undefined {
    assert(typeof is_collapsed === 'boolean')
    assert(STORAGE_KEYS[section].length > 0)

    const problem = storage_write(STORAGE_KEYS[section], inactive_collapsed_format(is_collapsed))
    const subject = `docket cannot keep whether inactive ${section} are shown.`

    if (problem === 'blocked') return `Site storage is blocked, so ${subject}`
    if (problem === 'full') return `Site storage is full, so ${subject}`

    return undefined
}

export function is_inactive_collapsed_initial(section: InactiveSection): boolean {
    assert(STORAGE_KEYS[section].length > 0)
    assert(INACTIVE_COLLAPSED_TEXT_LENGTH_MAX > 0)

    const text = storage_read(STORAGE_KEYS[section], INACTIVE_COLLAPSED_TEXT_LENGTH_MAX)

    if (text === undefined) return IS_INACTIVE_COLLAPSED_DEFAULT

    return inactive_collapsed_parse(text) ?? IS_INACTIVE_COLLAPSED_DEFAULT
}
