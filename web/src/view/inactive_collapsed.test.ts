import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { assert } from '../lib/assert'
import {
    inactive_collapsed_format,
    inactive_collapsed_parse,
    INACTIVE_COLLAPSED_TEXT_LENGTH_MAX,
    IS_INACTIVE_COLLAPSED_DEFAULT,
    STORAGE_KEYS,
} from './inactive_collapsed'


const TEXTS_FOREIGN: readonly string[] = Object.freeze([
    '',
    ' true',
    'true ',
    '0',
    '1',
    'FALSE',
    'fals',
    'open',
    'True',
    'yes',
])


describe('the stored inactive section', () => {
    test('starts collapsed', () => {
        expect(IS_INACTIVE_COLLAPSED_DEFAULT).toBe(true)
        expect(inactive_collapsed_parse('true')).toBe(IS_INACTIVE_COLLAPSED_DEFAULT)
    })

    test('is kept apart for labels and projects', () => {
        const keys = Object.values(STORAGE_KEYS)
        const distinct = new Set(keys)

        expect(distinct.size).toBe(keys.length)
        expect(STORAGE_KEYS.projects).toBe('docket.inactive.collapsed')
    })

    test('parse inverts format for both states', () => {
        fc.assert(fc.property(fc.boolean(), (is_collapsed) => {
            const text = inactive_collapsed_format(is_collapsed)

            expect(text.length).toBeLessThanOrEqual(INACTIVE_COLLAPSED_TEXT_LENGTH_MAX)
            expect(inactive_collapsed_parse(text)).toBe(is_collapsed)
        }))

        expect(inactive_collapsed_format(true)).toBe('true')
        expect(inactive_collapsed_format(false)).toBe('false')
    })

    test('parse accepts only text that format writes', () => {
        const text_arbitrary = fc.string({ maxLength: INACTIVE_COLLAPSED_TEXT_LENGTH_MAX })

        fc.assert(fc.property(text_arbitrary, (text) => {
            expect(text.length).toBeLessThanOrEqual(INACTIVE_COLLAPSED_TEXT_LENGTH_MAX)

            const is_collapsed = inactive_collapsed_parse(text)

            if (is_collapsed !== undefined) {
                expect(inactive_collapsed_format(is_collapsed)).toBe(text)
            }
        }))

        for (let index = 0; index < TEXTS_FOREIGN.length; index += 1) {
            const text = TEXTS_FOREIGN[index]

            assert(text !== undefined)
            assert(text.length <= INACTIVE_COLLAPSED_TEXT_LENGTH_MAX)

            expect(inactive_collapsed_parse(text)).toBeUndefined()
        }

        expect(TEXTS_FOREIGN).not.toContain(inactive_collapsed_format(false))
    })
})
