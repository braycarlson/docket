import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { assert } from '../lib/assert'
import { prose_of } from './prose'


interface LengthRange {
    readonly max: number
    readonly min: number
}


const ALPHABET_MARKDOWN = '`~#* ab\n'
const ALPHABET_PLAIN = '#* abc\n'

const TEXTS_FENCE_LEFT: readonly string[] = Object.freeze([
    '```~`~`',
    '`~`~~~b\n',
    '`b\n*`~~~',
    '`a`~~~```x',
])


describe('prose_of', () => {
    test('keeps one line for every line of the text', () => {
        fc.assert(fc.property(text_of(ALPHABET_MARKDOWN, { max: 60, min: 0 }), (text) => {
            expect(text.length).toBeLessThanOrEqual(60)
            expect(prose_of(text).split('\n')).toHaveLength(text.split('\n').length)
        }))

        expect(prose_of('')).toBe('')
        expect(prose_of('a\n`b`\nc')).toBe('a\n   \nc')
    })

    test('leaves text without backticks or tildes unchanged', () => {
        fc.assert(fc.property(text_of(ALPHABET_PLAIN, { max: 60, min: 0 }), (text) => {
            expect(text).not.toContain('`')
            expect(prose_of(text)).toBe(text)
        }))

        expect(prose_of('# a')).toBe('# a')
        expect(prose_of('**b**')).toBe('**b**')
    })

    test('reaches its fixed point in one pass', () => {
        const examples = TEXTS_FENCE_LEFT.map((text): [string] => [text])

        const property = fc.property(text_of(ALPHABET_MARKDOWN, { max: 60, min: 0 }), (text) => {
            expect(text.length).toBeLessThanOrEqual(60)

            const prose = prose_of(text)

            expect(prose_of(prose)).toBe(prose)
        })

        fc.assert(property, { examples })

        expect(prose_of('a `b` c')).toBe('a     c')
        expect(prose_of('a     c')).toBe('a     c')
    })

    test('blanks fenced lines and code spans but keeps the prose around them', () => {
        expect(prose_of('a `**b**` c')).toBe('a         c')
        expect(prose_of('x\n```\n# y\n```\n# z')).toBe('x\n\n\n\n# z')
        expect(prose_of('one `x\n\n**y**` two')).toBe('one `x\n\n**y**` two')
        expect(prose_of('x ~~~ y')).toBe('x ~~~ y')
        expect(prose_of('`a`~~~b\n# c')).toBe('      b\n# c')
    })
})


function text_of(alphabet: string, length: LengthRange): fc.Arbitrary<string> {
    assert(alphabet.length > 0)
    assert(length.min <= length.max)

    const character = fc
        .integer({ max: alphabet.length - 1, min: 0 })
        .map((index) => alphabet.charAt(index))

    const characters = fc.array(character, { maxLength: length.max, minLength: length.min })

    return characters.map((parts) => parts.join(''))
}
