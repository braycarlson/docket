import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { assert } from '../lib/assert'
import {
    is_issue_key,
    issue_key_format,
    issue_key_parse,
    project_key_from,
} from './issue_key'
import { ISSUE_NUMBER_MAX } from './limits'


const DIGITS = Object.freeze(characters('0', 10))
const LETTERS = Object.freeze(characters('A', 26))
const PATTERN_REFERENCE = /^[A-Z][\dA-Z]{1,5}-[1-9]\d{0,6}$/v


describe('issue keys', () => {
    test('parse inverts format', () => {
        const number = fc.integer({ max: ISSUE_NUMBER_MAX, min: 1 })

        fc.assert(fc.property(project_text(), number, (text, value) => {
            const key = issue_key_format(project_key_from(text), value)

            expect(issue_key_parse(key)).toStrictEqual({ number: value, project: text })
            expect(is_issue_key(key)).toBe(true)
        }))

        expect(issue_key_parse('WEB-12')).toStrictEqual({ number: 12, project: 'WEB' })
        expect(is_issue_key('WEB-12')).toBe(true)
    })

    test('accept exactly what the reference pattern accepts', () => {
        const text = fc.oneof(fc.string({ maxLength: 16 }), key_text_near())

        fc.assert(fc.property(text, (candidate) => {
            expect(candidate.length).toBeLessThanOrEqual(16)

            const is_reference = PATTERN_REFERENCE.test(candidate)

            expect(is_issue_key(candidate)).toBe(is_reference)
            expect(issue_key_parse(candidate) !== undefined).toBe(is_reference)
        }))

        expect(is_issue_key('web-12')).toBe(false)
        expect(is_issue_key('WEB-012')).toBe(false)
        expect(issue_key_parse('WEB-0')).toBeUndefined()
    })
})


function characters(first: string, count: number): string[] {
    assert(first.length === 1)
    assert(count > 0)

    const start = first.codePointAt(0) ?? 0
    const list: string[] = []

    for (let index = 0; index < count; index += 1) {
        list.push(String.fromCodePoint(start + index))
    }

    return list
}

function key_text_near(): fc.Arbitrary<string> {
    assert(LETTERS.length === 26)
    assert(DIGITS.length === 10)

    const letters = fc.array(fc.constantFrom(...LETTERS), { maxLength: 7, minLength: 1 })
    const digits = fc.array(fc.constantFrom(...DIGITS), { maxLength: 8, minLength: 1 })

    return fc.tuple(letters, digits).map(([head, tail]) => `${head.join('')}-${tail.join('')}`)
}

function project_text(): fc.Arbitrary<string> {
    assert(LETTERS.length === 26)
    assert(DIGITS.length === 10)

    const rest = fc.array(fc.constantFrom(...LETTERS, ...DIGITS), { maxLength: 5, minLength: 1 })

    return fc.tuple(fc.constantFrom(...LETTERS), rest).map(([first, tail]) => first + tail.join(''))
}
