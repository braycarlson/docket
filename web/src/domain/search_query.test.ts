import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { assert } from '../lib/assert'
import { INPUT_LENGTH_MAX } from './limits'
import { is_query_match, query_parse } from './search_query'
import { label_name_from } from './text_rules'


interface Piece {
    readonly is_upper: boolean
    readonly separator: string
    readonly word: string
}

interface Sample {
    readonly texts: readonly string[]
    readonly words: ReadonlySet<string>
}


const HIDDEN_COUNT_MAX = 3
const PIECE_COUNT_MAX = 6
const SPACE_IDEOGRAPHIC = '\u{3000}'
const SPACE_NO_BREAK = '\u{A0}'
const SURROGATE_HIGH = '\u{D840}'
const SURROGATE_LOW = '\u{DC00}'
const SURROGATE_PAIR = '\u{20000}'
const TEXT_COUNT_MAX = 4
const TOKENS_HIDING: readonly string[] = Object.freeze(['-1', '-Dvulkan=true', '-t'])

const SEPARATORS: readonly string[] = Object.freeze([
    ' ',
    '-',
    ', ',
    ': ',
    '/',
    ' (',
    '." ',
    '_',
])

const TOKENS: readonly string[] = Object.freeze([
    '(high',
    '-',
    '--',
    '--Fix',
    '-=',
    '->',
    'Low)',
    'a-b',
    'go',
    'the',
])

const WORDS: readonly string[] = Object.freeze([
    'build',
    'django',
    'form',
    'format',
    'formatter',
    'go',
    'goes',
    'rust',
    'trust',
    'ui',
])


describe('query_parse', () => {
    test('splits the words behind a dash from the rest of the text', () => {
        const query = query_parse('  -Formatter Quadratic   -JAVASCRIPT time ')

        expect(query.excluded).toStrictEqual(['formatter', 'javascript'])
        expect(query.included).toBe('quadratic time')
        expect(query.literal).toBeUndefined()
        expect(query_parse('Push -T now').literal).toBe('push -t now')
    })

    test('leaves a dash inside a word, two dashes, and signs in the text', () => {
        const texts = ['code-parser', '--fix', 'a - b', 'x -> y', 'a -= b', 'pre- and post-']

        expect(texts.map((text) => query_parse(text).included)).toStrictEqual(texts)
        expect(texts.flatMap((text) => query_parse(text).excluded)).toStrictEqual([])
    })

    test('waits for the word behind a dash that ends the text', () => {
        expect(query_parse(' - ')).toStrictEqual(query_parse(''))
        expect(query_parse('parser -')).toStrictEqual(query_parse('parser'))
        expect(query_parse('-ui -')).toStrictEqual(query_parse('-ui'))
        expect(is_found('-', ['WEB'])).toBe(true)
    })

    test('splits at every kind of space', () => {
        const chained = `-formatter\t-javascript${SPACE_NO_BREAK}slow\n${SPACE_IDEOGRAPHIC}list`

        expect(query_parse(chained).excluded).toStrictEqual(['formatter', 'javascript'])
        expect(query_parse(chained).included).toBe('slow list')
    })
})

describe('text without a word behind a dash', () => {
    test('is found where it occurs as typed, ignoring case', () => {
        const tokens = fc.array(fc.constantFrom(...TOKENS), { maxLength: 6, minLength: 1 })

        fc.assert(fc.property(tokens, tokens, (typed, source) => {
            fc.pre(typed.at(-1) !== '-')

            const is_held = source.join(' ').includes(typed.join(' '))

            expect(is_found(typed.join(' ').toUpperCase(), ['WEB', source.join(' ')])).toBe(is_held)
        }))
    })

    test('is one phrase', () => {
        expect(is_found('go to label  ui', ['Go to label ui'])).toBe(true)
        expect(is_found('go to label ui', ['Go to label build'])).toBe(false)
        expect(is_found('go to label ui', ['Go to label', 'ui'])).toBe(false)
    })

    test('accepts half of a surrogate pair and finds a whole one', () => {
        const texts = [`Sort ${SURROGATE_PAIR} last`]

        expect(is_found(SURROGATE_LOW, texts)).toBe(false)
        expect(is_found(SURROGATE_PAIR, texts)).toBe(true)
        expect(is_found(`-${SURROGATE_LOW}`, texts)).toBe(false)
        expect(is_found(`-a${SURROGATE_HIGH}`, texts)).toBe(true)
        expect(is_found(`-${SURROGATE_PAIR}`, texts)).toBe(false)
    })
})

describe('a word behind a dash', () => {
    test('hides exactly the texts that hold it as a whole word', () => {
        const word = fc.constantFrom(...WORDS)

        fc.assert(fc.property(sample_arbitrary(), word, (sample, excluded) => {
            const is_held = sample.words.has(excluded)

            expect(query_parse(`-${excluded}`).excluded).toStrictEqual([excluded])
            expect(is_found(`-${excluded.toUpperCase()}`, sample.texts)).toBe(!is_held)
        }))
    })

    test('hides from the results of the other text, wherever it stands', () => {
        const hidden = fc.uniqueArray(fc.constantFrom(...WORDS), { maxLength: HIDDEN_COUNT_MAX })
        const place = fc.nat({ max: 2 })

        fc.assert(fc.property(sample_arbitrary(), hidden, place, (sample, words, start) => {
            const plain = sample.texts[0]?.split(' ').slice(0, 2) ?? []
            const chained = plain.toSpliced(start, 0, ...words.map((word) => `-${word}`))
            const is_hidden = words.some((word) => sample.words.has(word))

            expect(is_found(chained.join(' '), sample.texts)).toBe(!is_hidden)
            expect(is_found([...chained, 'zig'].join(' '), sample.texts)).toBe(false)
        }))
    })

    test('hides more with each word in a chain', () => {
        const chained = '-formatter -javascript'

        expect(is_found(chained, ['WEB-1', 'Slow list', 'formatter', 'go'])).toBe(false)
        expect(is_found(chained, ['WEB-2', 'Slow list', 'javascript'])).toBe(false)
        expect(is_found(chained, ['WEB-3', 'Sort JavaScript imports', 'go'])).toBe(false)
        expect(is_found(chained, ['WEB-4', 'Slow list', 'go'])).toBe(true)
        expect(is_found(chained, ['WEB-5', 'Reformatters stall', 'go'])).toBe(true)
    })

    test('hides by the labels that the other text is not found in', () => {
        const labels = [label_name_from('code-parser')]

        expect(is_query_match(query_parse('slow'), ['Slow list'], labels)).toBe(true)
        expect(is_query_match(query_parse('parser'), ['Slow list'], labels)).toBe(false)
        expect(is_query_match(query_parse('slow -parser'), ['Slow list'], labels)).toBe(false)
        expect(is_query_match(query_parse('slow -lexer'), ['Slow list'], labels)).toBe(true)
    })

    test('keeps a hyphenated name apart from the names that share a word with it', () => {
        expect(is_found('-false-negative', ['false-negative'])).toBe(false)
        expect(is_found('-false-negative', ['false-positive'])).toBe(true)
        expect(is_found('-false', ['false-positive'])).toBe(false)
        expect(is_found('-positive rate', ['The false-positive rate'])).toBe(false)
    })

    test('reads letters outside of ASCII as part of a word', () => {
        const texts = ['Caf\u{E9} opens late']

        expect(is_found('-caf', texts)).toBe(true)
        expect(is_found('-CAF\u{C9}', texts)).toBe(false)
        expect(is_found('CAF\u{C9} -lat', texts)).toBe(true)
    })
})

describe('text that starts with an ordinary word', () => {
    test('is found at every key press where it occurs as typed', () => {
        const token = fc.constantFrom(...TOKENS, ...TOKENS_HIDING)
        const tokens = fc.array(token, { maxLength: 8, minLength: 1 })

        fc.assert(fc.property(tokens, fc.nat(), fc.nat(), (source, start, length) => {
            const rest = source.slice(start % source.length)

            fc.pre(TOKENS.some((ordinary) => ordinary === rest[0]))

            const typed = rest.join(' ')
            const partial = typed.slice(0, length % typed.length)

            expect(is_found(partial, [source.join(' ')])).toBe(true)
            expect(is_found(typed, [source.join(' ').toUpperCase()])).toBe(true)
        }))
    })

    test('hides by a word behind a dash everywhere else', () => {
        const title = 'Lists git push -t'
        const typed = 'git push -t'

        expect(is_found(typed, [title])).toBe(true)
        expect(is_found(typed, ['Lists git push for t'])).toBe(false)
        expect(is_found(typed, ['Lists git push --tags'])).toBe(true)
        expect(is_found('-t git push', [title])).toBe(false)
        expect(is_found('-t', [title])).toBe(false)
    })
})


function is_found(typed: string, texts: readonly string[]): boolean {
    assert(typed.length <= INPUT_LENGTH_MAX)
    assert(texts.length > 0)

    return is_query_match(query_parse(typed), texts, [])
}

function sample_arbitrary(): fc.Arbitrary<Sample> {
    assert(SEPARATORS.length > 0)
    assert(WORDS.length > 0)

    const piece = fc.record({
        is_upper: fc.boolean(),
        separator: fc.constantFrom(...SEPARATORS),
        word: fc.constantFrom(...WORDS),
    })

    const pieces = fc.array(piece, { maxLength: PIECE_COUNT_MAX, minLength: 1 })
    const texts = fc.array(pieces, { maxLength: TEXT_COUNT_MAX, minLength: 1 })

    return texts.map((list) => sample_build(list))
}

function sample_build(texts: readonly (readonly Piece[])[]): Sample {
    assert(texts.length > 0)
    assert(texts.length <= TEXT_COUNT_MAX)

    const words = texts.flatMap((pieces) => pieces.map((piece) => piece.word))

    return { texts: texts.map((pieces) => text_build(pieces)), words: new Set(words) }
}

function text_build(pieces: readonly Piece[]): string {
    assert(pieces.length > 0)
    assert(pieces.length <= PIECE_COUNT_MAX)

    const parts = pieces.map((piece) => {
        if (piece.is_upper) return `${piece.word.toUpperCase()}${piece.separator}`

        return `${piece.word}${piece.separator}`
    })

    return parts.join('')
}
