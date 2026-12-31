import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { assert, fail, unreachable } from '../lib/assert'
import { member_parse } from '../lib/member'
import { DESCRIPTION_LENGTH_MAX, TITLE_LENGTH_MAX } from './limits'
import {
    comment_check,
    description_check,
    label_check,
    PHRASES_FILLER,
    project_name_check,
    text_length,
    TEXT_UNITS_MAX,
    title_check,
} from './text_rules'
import vectors from './text_rules.vectors.json' with { type: 'json' }
import type { TextField, TextProblem } from './text_rules'


type Vector = Readonly<typeof vectors[number]>


const PATTERN_LABEL_REFERENCE = /^[a-z][\d\-a-z]{0,23}$/v
const POINT_ASTRAL = String.fromCodePoint(0x1_D4_00)

const TEXT_FIELDS: readonly TextField[] = Object.freeze([
    'comment',
    'description',
    'label',
    'project_name',
    'title',
])

const WORDS_CLEAN = Object.freeze([
    'cache',
    'issue',
    'parser',
    'queue',
    'request',
    'retry',
    'token',
    'update',
])


describe('text_length', () => {
    test('counts code points the way Array.from does', () => {
        fc.assert(fc.property(fc.string({ unit: 'binary' }), (text) => {
            expect(text_length(text)).toBe((text.match(/[\s\S]/gv) ?? []).length)
            expect(text_length(text)).toBeLessThanOrEqual(text.length)
        }))

        expect(text_length('')).toBe(0)
        expect(text_length('ab')).toBe(2)
        expect(text_length(POINT_ASTRAL)).toBe(1)
    })
})

describe('title_check', () => {
    test('accepts the limit and rejects one code point past it', () => {
        const limit = POINT_ASTRAL.repeat(TITLE_LENGTH_MAX)

        expect(title_check(limit)).toBeUndefined()
        const problem = title_check(`${limit}${POINT_ASTRAL}`)

        expect(problem?.message).toContain('the limit is 72')
        expect(text_length(limit)).toBe(72)
    })

    test('rejects a trailing period, a line break, and surrounding space', () => {
        expect(title_check('Fix the parser.')?.message).toContain('period')
        expect(title_check('Fix the\nparser')?.message).toContain('one line')
        expect(title_check(' Fix the parser')?.message).toContain('space')
        expect(title_check('')?.message).toContain('empty')
    })

    test('rejects em dashes and en dashes anywhere', () => {
        const words = fc.array(fc.constantFrom(...WORDS_CLEAN), { maxLength: 6, minLength: 1 })
        const dashes = fc.constantFrom(String.fromCodePoint(0x20_14), String.fromCodePoint(0x20_13))

        fc.assert(fc.property(words, dashes, (list, dash) => {
            const problem = title_check(`Fix ${dash} ${list.join(' ')}`)

            expect(problem?.field).toBe('title')
            expect(problem?.message).toMatch(/dash/v)
        }))

        expect(title_check('Fix the 12-hour clock')).toBeUndefined()
    })
})

describe('description_check', () => {
    test('accepts plain sentences built from clean words', () => {
        fc.assert(fc.property(sentence(), (text) => {
            expect(description_check(text)).toBeUndefined()
            expect(text.length).toBeLessThanOrEqual(DESCRIPTION_LENGTH_MAX)
        }))

        expect(description_check('')).toBeUndefined()
        expect(description_check('Retry the request once.')).toBeUndefined()
    })

    test('rejects every filler phrase at a word boundary', () => {
        const phrases = fc.constantFrom(...PHRASES_FILLER)

        fc.assert(fc.property(sentence(), phrases, (text, phrase) => {
            const problem = description_check(`${text} ${phrase.toUpperCase()} ${text}`)

            expect(problem?.field).toBe('description')
            expect(problem?.message).toContain(phrase)
        }))

        const distinct = new Set(PHRASES_FILLER)

        expect(PHRASES_FILLER).toContain('robust')
        expect(distinct.size).toBe(PHRASES_FILLER.length)
    })

    test('ignores a filler phrase inside a longer word', () => {
        expect(description_check('Measure robustness under load.')).toBeUndefined()
        expect(description_check('Measure it robustly.')).toBeUndefined()
        expect(description_check('Make it robust.')?.message).toContain('robust')
    })

    test('rejects headings and bold markers', () => {
        expect(description_check('Done when\n## Steps')?.message).toContain('heading')
        expect(description_check('Fix the **parser** now.')?.message).toContain('bold')
        expect(comment_check('Fix the `**parser**` now.')).toBeUndefined()
    })
})

describe('label_check', () => {
    test('accepts lowercase names and rejects everything else', () => {
        fc.assert(fc.property(fc.string({ maxLength: 30 }), (text) => {
            expect(text.length).toBeLessThanOrEqual(30)
            expect(label_check(text) === undefined).toBe(PATTERN_LABEL_REFERENCE.test(text))
        }))

        expect(label_check('needs-triage')).toBeUndefined()
        expect(label_check('9lives')?.message).toContain('starting with a letter')
        expect(label_check('')?.message).toContain('empty')
    })
})

describe('project_name_check', () => {
    test('accepts each filler phrase that a title refuses', () => {
        for (let index = 0; index < PHRASES_FILLER.length; index += 1) {
            const phrase = PHRASES_FILLER[index]

            assert(phrase !== undefined)

            expect(title_check(phrase)?.message).toContain(`"${phrase}"`)
            expect(project_name_check(phrase)).toBeUndefined()
        }

        expect(PHRASES_FILLER.length).toBeGreaterThan(0)
        expect(project_name_check('')?.message).toContain('empty')
    })
})

describe('the vectors the Zig server also checks', () => {
    test('give each text the expected message, or none', () => {
        expect(vectors.length).toBeGreaterThanOrEqual(60)

        for (let index = 0; index < vectors.length; index += 1) {
            const vector = vectors[index]

            assert(vector !== undefined)

            const problem = vector_check(vector)
            const found = { message: problem?.message, text: vector.text }

            expect(found).toStrictEqual({ message: vector.message ?? undefined, text: vector.text })
        }

        const accepted = vectors.filter((vector) => vector.message === null)

        expect(accepted.length).toBeGreaterThan(0)
        expect(accepted.length).toBeLessThan(vectors.length)
    })
})


function vector_check(vector: Vector): TextProblem | undefined {
    assert(vector.text.length <= TEXT_UNITS_MAX)
    assert(vector.field.length > 0)

    const field = member_parse(TEXT_FIELDS, vector.field)

    switch (field) {
        case 'comment': {
            return comment_check(vector.text)
        }

        case 'description': {
            return description_check(vector.text)
        }

        case 'label': {
            return label_check(vector.text)
        }

        case 'project_name': {
            return project_name_check(vector.text)
        }

        case 'title': {
            return title_check(vector.text)
        }

        case undefined: {
            return fail(`${vector.field} is not a text field`)
        }

        default: {
            return unreachable(field)
        }
    }
}

function sentence(): fc.Arbitrary<string> {
    assert(WORDS_CLEAN.length > 0)
    assert(WORDS_CLEAN.every((word) => description_check(word) === undefined))

    const words = fc.array(fc.constantFrom(...WORDS_CLEAN), { maxLength: 12, minLength: 1 })

    return words.map((list) => `${list.join(' ')}.`)
}
