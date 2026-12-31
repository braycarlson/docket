import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { STATUSES } from '../domain/issue'
import { assert } from '../lib/assert'
import {
    GROUPS_COLLAPSED_DEFAULT,
    groups_collapsed_format,
    groups_collapsed_parse,
    GROUPS_COLLAPSED_TEXT_LENGTH_MAX,
    groups_collapsed_toggle,
} from './groups_collapsed'
import type { Status } from '../domain/issue'


const TEXTS_FOREIGN: readonly string[] = Object.freeze([
    ',',
    'todo,',
    ',todo',
    'todo,todo',
    'done,todo',
    'Todo',
    ' todo',
    'todo ',
    'started',
    'todo;done',
])

const COLLAPSED = fc.subarray([...STATUSES])
const STATUS = fc.constantFrom(...STATUSES)


describe('groups_collapsed', () => {
    test('opens only in progress by default', () => {
        expect(STATUSES.filter((status) => !GROUPS_COLLAPSED_DEFAULT.includes(status)))
            .toStrictEqual(['in_progress'])

        expect(groups_collapsed_parse(groups_collapsed_format(GROUPS_COLLAPSED_DEFAULT)))
            .toStrictEqual(GROUPS_COLLAPSED_DEFAULT)
    })

    test('reads back every set it writes', () => {
        fc.assert(fc.property(COLLAPSED, (collapsed) => {
            assert(collapsed.length <= STATUSES.length)

            const text = groups_collapsed_format(collapsed)

            expect(text.length).toBeLessThanOrEqual(GROUPS_COLLAPSED_TEXT_LENGTH_MAX)
            expect(groups_collapsed_parse(text)).toStrictEqual(collapsed)
        }))

        expect(groups_collapsed_format(['todo', 'done'])).toBe('todo,done')
        expect(groups_collapsed_parse('')).toStrictEqual([])
    })

    test('refuses text it did not write', () => {
        for (let index = 0; index < TEXTS_FOREIGN.length; index += 1) {
            const text = TEXTS_FOREIGN[index]

            assert(text !== undefined)

            expect(groups_collapsed_parse(text)).toBeUndefined()
        }
    })

    test('flips only the toggled group, and twice restores the set', () => {
        fc.assert(fc.property(COLLAPSED, STATUS, (collapsed, status) => {
            assert(collapsed.length <= STATUSES.length)

            const once = groups_collapsed_toggle(collapsed, status)
            const twice = groups_collapsed_toggle(once, status)

            expect(once.includes(status)).toBe(!collapsed.includes(status))
            expect(others_of(once, status)).toStrictEqual(others_of(collapsed, status))
            expect(twice).toStrictEqual(collapsed)
        }))

        expect(groups_collapsed_toggle(['todo'], 'done')).toStrictEqual(['todo', 'done'])
    })
})


function others_of(collapsed: readonly Status[], status: Status): readonly Status[] {
    assert(collapsed.length <= STATUSES.length)
    assert(STATUSES.includes(status))

    return collapsed.filter((member) => member !== status)
}
