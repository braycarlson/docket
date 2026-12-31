import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { project_key_from } from '../domain/issue_key'
import { LABEL_NAME_LENGTH_MAX } from '../domain/limits'
import { label_name_from } from '../domain/text_rules'
import { assert } from '../lib/assert'
import { route_format, route_of, route_parse } from './router'
import type { Route } from './router'


const DIGITS = Object.freeze(characters('0', 10))
const LETTERS = Object.freeze(characters('A', 26))
const LETTERS_LOWER = Object.freeze(characters('a', 26))
const ORIGIN = 'http://127.0.0.1:4747'
const PARAMETER = 'project'
const PARAMETER_LABEL = 'label'
const PATTERN_REFERENCE = /^[A-Z][\dA-Z]{1,5}$/v
const TEXT_LENGTH_MAX = 300
const LABEL_UNITS = Object.freeze([...LETTERS_LOWER, ...DIGITS, '-'])


describe('routes', () => {
    test('parse inverts format', () => {
        fc.assert(fc.property(route_arbitrary(), href_arbitrary(), (route, href) => {
            const formatted = route_format(route, href)

            expect(route_parse(formatted)).toStrictEqual(route)
            expect(route_format(route, formatted)).toBe(formatted)
        }))

        expect(route_parse(`${ORIGIN}/?project=WEB`)).toStrictEqual({ project: 'WEB' })
    })

    test('format keeps every other part of the address', () => {
        fc.assert(fc.property(route_arbitrary(), href_arbitrary(), (route, href) => {
            const formatted = route_format(route, href)

            expect(address_bare(formatted)).toBe(address_bare(href))
            expect(entries_other(formatted)).toStrictEqual(entries_other(href))
        }))

        const address = `${ORIGIN}/a?b=1#c`

        expect(route_format({ project: undefined }, address)).toBe(address)
        expect(entries_other(`${ORIGIN}/?b=1&project=WEB`)).toStrictEqual([['b', '1']])
    })

    test('format leaves no empty query behind', () => {
        const project = project_key_from('WEB')

        expect(route_format({ project: undefined }, `${ORIGIN}/?project=WEB`)).toBe(`${ORIGIN}/`)
        expect(route_format({ project: undefined }, `${ORIGIN}/?`)).toBe(`${ORIGIN}/`)
        expect(route_format({ project }, `${ORIGIN}/`)).toBe(`${ORIGIN}/?project=WEB`)
        expect(route_format({ project }, `${ORIGIN}/?project=A&project=B`)).toBe(
            `${ORIGIN}/?project=WEB`,
        )
    })

    test('parse accepts exactly what the reference pattern accepts', () => {
        const text = fc.oneof(fc.string({ maxLength: TEXT_LENGTH_MAX }), project_text_near())

        fc.assert(fc.property(text, (candidate) => {
            assert(candidate.length <= TEXT_LENGTH_MAX)

            const query = new URLSearchParams([[PARAMETER, candidate]])
            const route = route_parse(`${ORIGIN}/?${query.toString()}`)
            const is_reference = PATTERN_REFERENCE.test(candidate)

            expect(route.project !== undefined).toBe(is_reference)
            expect(route.project === undefined || route.project === candidate).toBe(true)
        }))

        expect(route_parse(`${ORIGIN}/?project=web`).project).toBeUndefined()
        expect(route_parse(`${ORIGIN}/?project=W`).project).toBeUndefined()
    })

    test('parse takes an address without the parameter as all issues', () => {
        expect(route_parse(`${ORIGIN}/`)).toStrictEqual({ project: undefined })
        expect(route_parse(`${ORIGIN}/?filter=WEB#project=WEB`)).toStrictEqual(
            { project: undefined },
        )
    })
})

describe('routes with a label', () => {
    test('parse inverts format', () => {
        fc.assert(fc.property(route_labeled_arbitrary(), href_arbitrary(), (route, href) => {
            const formatted = route_format(route, href)

            expect(route_parse(formatted)).toStrictEqual(route)
            expect(route_format(route, formatted)).toBe(formatted)
        }))

        expect(route_parse(`${ORIGIN}/?project=WEB&label=parser`)).toStrictEqual(
            { label: 'parser', project: 'WEB' },
        )

        expect(route_parse(`${ORIGIN}/?label=parser`)).toStrictEqual(
            { label: 'parser', project: undefined },
        )
    })

    test('format replaces the label and the project already in the address', () => {
        const pair = fc.tuple(route_labeled_arbitrary(), route_labeled_arbitrary())

        fc.assert(fc.property(pair, href_arbitrary(), ([first, second], href) => {
            const direct = route_format(second, href)

            expect(route_format(second, route_format(first, href))).toBe(direct)
            expect(route_parse(direct)).toStrictEqual(second)
        }))

        const address = `${ORIGIN}/?label=ui&label=parser`

        expect(route_format({ project: undefined }, address)).toBe(`${ORIGIN}/`)
    })

    test('format puts the label after the project', () => {
        const label = label_name_from('parser')
        const project = project_key_from('WEB')

        expect(route_format({ label, project }, `${ORIGIN}/`)).toBe(
            `${ORIGIN}/?project=WEB&label=parser`,
        )

        expect(route_format({ label, project: undefined }, `${ORIGIN}/?project=WEB`)).toBe(
            `${ORIGIN}/?label=parser`,
        )

        expect(route_format({ project }, `${ORIGIN}/?label=parser`)).toBe(`${ORIGIN}/?project=WEB`)
    })

    test('parse accepts exactly the names a label may have', () => {
        const text = fc.oneof(fc.string({ maxLength: TEXT_LENGTH_MAX }), label_text_near())

        fc.assert(fc.property(text, (candidate) => {
            assert(candidate.length <= TEXT_LENGTH_MAX)

            const query = new URLSearchParams([[PARAMETER_LABEL, candidate]])
            const route = route_parse(`${ORIGIN}/?${query.toString()}`)
            const is_reference = is_label_reference(candidate)

            expect(route.label !== undefined).toBe(is_reference)
            expect(route.label === undefined || route.label === candidate).toBe(true)
        }))

        expect(route_parse(`${ORIGIN}/?label=Parser`).label).toBeUndefined()
        expect(route_parse(`${ORIGIN}/?label=9lives`).label).toBeUndefined()
    })
})


function address_bare(href: string): string {
    assert(URL.canParse(href))
    assert(PARAMETER.length > 0)

    const url = new URL(href)

    url.search = ''

    return url.href
}

function characters(first: string, count: number): string[] {
    assert(first.length === 1)
    assert(count > 0)

    const start = first.codePointAt(0) ?? 0
    const list: string[] = []

    for (let index = 0; index < count; index += 1) {
        list.push(String.fromCodePoint(start + index))
    }

    assert(list.length === count)

    return list
}

function entries_other(href: string): readonly (readonly [string, string])[] {
    assert(URL.canParse(href))
    assert(PARAMETER.length > 0)

    const url = new URL(href)

    return [...url.searchParams].filter(([name]) => name !== PARAMETER)
}

function href_arbitrary(): fc.Arbitrary<string> {
    assert(ORIGIN.startsWith('http://'))
    assert(URL.canParse(ORIGIN))

    const settings = { withFragments: true, withQueryParameters: true }

    return fc.webUrl(settings).filter((href) => URL.canParse(href))
}

function is_label_reference(text: string): boolean {
    assert(text.length <= TEXT_LENGTH_MAX)
    assert(LETTERS_LOWER.length === 26)

    if (text.length > LABEL_NAME_LENGTH_MAX) return false
    if (!LETTERS_LOWER.includes(text.charAt(0))) return false

    for (let index = 1; index < text.length; index += 1) {
        if (!LABEL_UNITS.includes(text.charAt(index))) return false
    }

    return true
}

function label_text(): fc.Arbitrary<string> {
    assert(LETTERS_LOWER.length === 26)
    assert(LABEL_UNITS.length > LETTERS_LOWER.length)

    const first = fc.constantFrom(...LETTERS_LOWER)
    const units = fc.constantFrom(...LABEL_UNITS)
    const rest = fc.array(units, { maxLength: LABEL_NAME_LENGTH_MAX - 1 })

    return fc.tuple(first, rest).map(([letter, tail]) => letter + tail.join(''))
}

function label_text_near(): fc.Arbitrary<string> {
    assert(LETTERS_LOWER.length === 26)
    assert(LABEL_UNITS.length > LETTERS_LOWER.length)

    const unit = fc.constantFrom(...LABEL_UNITS, ' ', 'A')
    const units = fc.array(unit, { maxLength: LABEL_NAME_LENGTH_MAX + 2 })

    return fc.oneof(label_text(), units.map((list) => list.join('')))
}

function project_text(): fc.Arbitrary<string> {
    assert(LETTERS.length === 26)
    assert(DIGITS.length === 10)

    const rest = fc.array(fc.constantFrom(...LETTERS, ...DIGITS), { maxLength: 5, minLength: 1 })

    return fc.tuple(fc.constantFrom(...LETTERS), rest).map(([first, tail]) => first + tail.join(''))
}

function project_text_near(): fc.Arbitrary<string> {
    assert(LETTERS.length === 26)
    assert(DIGITS.length === 10)

    const lower = LETTERS.map((letter) => letter.toLowerCase())
    const unit = fc.constantFrom(...LETTERS, ...DIGITS, ...lower, '-', ' ')

    return fc.array(unit, { maxLength: 8 }).map((list) => list.join(''))
}

function route_arbitrary(): fc.Arbitrary<Route> {
    assert(LETTERS.length === 26)
    assert(DIGITS.length === 10)

    const project = fc.option(project_text().map(project_key_from), { nil: undefined })

    return project.map((key): Route => ({ project: key }))
}

function route_labeled_arbitrary(): fc.Arbitrary<Route> {
    assert(LETTERS.length === 26)
    assert(DIGITS.length === 10)

    const label = fc.option(label_text().map(label_name_from), { nil: undefined })
    const project = fc.option(project_text().map(project_key_from), { nil: undefined })

    return fc.tuple(project, label).map(([key, name]) => route_of(key, name))
}
