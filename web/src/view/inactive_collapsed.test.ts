import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { assert } from '../lib/assert'
import {
    inactive_collapsed_format,
    inactive_collapsed_parse,
    INACTIVE_COLLAPSED_TEXT_LENGTH_MAX,
    IS_INACTIVE_COLLAPSED_DEFAULT,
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
    })

    test('parse inverts format for both states', () => {
        fc.assert(fc.property(fc.boolean(), (is_collapsed) => {
            const text = inactive_collapsed_format(is_collapsed)

            expect(text.length).toBeLessThanOrEqual(INACTIVE_COLLAPSED_TEXT_LENGTH_MAX)
            expect(inactive_collapsed_parse(text)).toBe(is_collapsed)
        }))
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
    })
})
