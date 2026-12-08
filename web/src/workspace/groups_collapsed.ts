import { status_parse, STATUSES } from '../domain/issue'
import { assert } from '../lib/assert'
import { storage_read, storage_write } from '../lib/storage'
import type { Status } from '../domain/issue'


export const GROUPS_COLLAPSED_DEFAULT: readonly Status[] = Object.freeze([
    'backlog',
    'todo',
    'in_review',
    'done',
    'canceled',
])

export const GROUPS_COLLAPSED_TEXT_LENGTH_MAX = STATUSES.join(',').length

const MESSAGE_BLOCKED = 'Site storage is blocked, so docket cannot keep which groups are open.'
const MESSAGE_FULL = 'Site storage is full, so docket cannot keep which groups are open.'
const SEPARATOR = ','
const STORAGE_KEY = 'docket.groups.collapsed'


export function groups_collapsed_format(collapsed: readonly Status[]): string {
    assert(collapsed.length <= STATUSES.length)
    assert(collapsed.every((status) => STATUSES.includes(status)))

    const text = STATUSES.filter((status) => collapsed.includes(status)).join(SEPARATOR)

    assert(text.length <= GROUPS_COLLAPSED_TEXT_LENGTH_MAX)

    return text
}

export function groups_collapsed_load(): readonly Status[] {
    assert(GROUPS_COLLAPSED_DEFAULT.length < STATUSES.length)
    assert(STORAGE_KEY.length > 0)

    const text = storage_read(STORAGE_KEY, GROUPS_COLLAPSED_TEXT_LENGTH_MAX)

    if (text === undefined) return GROUPS_COLLAPSED_DEFAULT

    return groups_collapsed_parse(text) ?? GROUPS_COLLAPSED_DEFAULT
}

export function groups_collapsed_parse(text: string): readonly Status[] | undefined {
    assert(text.length <= GROUPS_COLLAPSED_TEXT_LENGTH_MAX)
    assert(SEPARATOR.length === 1)

    if (text.length === 0) return []

    const names = text.split(SEPARATOR)
    const collapsed: Status[] = []

    for (let index = 0; index < names.length; index += 1) {
        const status = status_parse(names[index] ?? '')

        if (status === undefined) return undefined
        if (collapsed.includes(status)) return undefined

        collapsed.push(status)
    }

    if (groups_collapsed_format(collapsed) !== text) return undefined

    return collapsed
}

export function groups_collapsed_save(collapsed: readonly Status[]): string | undefined {
    assert(collapsed.length <= STATUSES.length)
    assert(STORAGE_KEY.length > 0)

    const problem = storage_write(STORAGE_KEY, groups_collapsed_format(collapsed))

    if (problem === 'blocked') return MESSAGE_BLOCKED
    if (problem === 'full') return MESSAGE_FULL

    return undefined
}

export function groups_collapsed_toggle(
    collapsed: readonly Status[],
    status: Status,
): readonly Status[] {
    assert(collapsed.length <= STATUSES.length)
    assert(STATUSES.includes(status))

    if (collapsed.includes(status)) return collapsed.filter((member) => member !== status)

    return STATUSES.filter((member) => member === status || collapsed.includes(member))
}
