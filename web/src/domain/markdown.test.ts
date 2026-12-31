import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { assert } from '../lib/assert'
import { markdown_parse } from './markdown'
import type { MarkdownBlock, MarkdownItem } from './markdown'
import type { MarkdownSpan } from './markdown_inline'


interface LengthRange {
    readonly max: number
    readonly min: number
}

interface SpanCase {
    readonly source: string
    readonly spans: readonly Partial<MarkdownSpan>[]
}


const DIGITS = '0123456789'
const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
const LETTERS_LOWER = 'abcdefghijklmnopqrstuvwxyz'
const PUNCTUATION_ASCII = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~'
const PUNCTUATION_CODE = '!"#$%&\'()*+,-./:;<=>?@[\\]^_{|}~'
const PUNCTUATION_FENCE = '!"#$%&\'()*+,-./:;<=>?@[\\]^_{|}'
const SCHEMES_ALLOWED: readonly string[] = Object.freeze(['http:', 'https:', 'mailto:'])

const CASES_CODE: readonly SpanCase[] = Object.freeze([
    { source: '`foo`', spans: [{ kind: 'code', text: 'foo' }] },
    { source: '`` foo ` bar ``', spans: [{ kind: 'code', text: 'foo ` bar' }] },
    { source: '` `` `', spans: [{ kind: 'code', text: '``' }] },
    { source: '`  ``  `', spans: [{ kind: 'code', text: ' `` ' }] },
    {
        source: '`foo\\`bar`',
        spans: [{ kind: 'code', text: 'foo\\' }, { kind: 'text', text: 'bar`' }],
    },
    { source: '```foo``', spans: [{ kind: 'text', text: '```foo``' }] },
])

const CASES_EMPHASIS: readonly SpanCase[] = Object.freeze([
    { source: '*foo bar*', spans: [{ is_emphasis: true, text: 'foo bar' }] },
    { source: 'a * foo bar*', spans: [{ is_emphasis: false, text: 'a * foo bar*' }] },
    { source: 'foo*bar*', spans: [{ text: 'foo' }, { is_emphasis: true, text: 'bar' }] },
    { source: '_foo bar_', spans: [{ is_emphasis: true, text: 'foo bar' }] },
    { source: 'foo_bar_', spans: [{ is_emphasis: false, text: 'foo_bar_' }] },
    { source: '*(*foo*)*', spans: [{ is_emphasis: true, text: '(foo)' }] },
    { source: '~~gone~~ kept', spans: [{ is_strike: true, text: 'gone' }, { text: ' kept' }] },
    { source: '\\*not emphasized*', spans: [{ is_emphasis: false, text: '*not emphasized*' }] },
    { source: '**not bold**', spans: [{ is_emphasis: false, text: '**not bold**' }] },
    { source: '<b>raw</b>', spans: [{ kind: 'text', text: '<b>raw</b>' }] },
])

const CASES_LINK: readonly SpanCase[] = Object.freeze([
    {
        source: '[docs](https://example.com)',
        spans: [{ href: 'https://example.com/', kind: 'link', text: 'docs' }],
    },
    {
        source: '[a](<https://example.com/b c>)',
        spans: [{ href: 'https://example.com/b%20c', kind: 'link' }],
    },
    {
        source: '[t](https://example.com "title")',
        spans: [{ href: 'https://example.com/', kind: 'link' }],
    },
    {
        source: '[x](javascript:alert(1))',
        spans: [{ kind: 'text', text: '[x](javascript:alert(1))' }],
    },
    {
        source: '<https://example.com/a>',
        spans: [{ href: 'https://example.com/a', kind: 'link' }],
    },
    {
        source: '<javascript:alert(1)>',
        spans: [{ kind: 'text', text: '<javascript:alert(1)>' }],
    },
    {
        source: 'see https://example.com/a.',
        spans: [{ text: 'see ' }, { kind: 'link', text: 'https://example.com/a' }, { text: '.' }],
    },
    {
        source: '(https://example.com/a_(b))',
        spans: [{ text: '(' }, { kind: 'link', text: 'https://example.com/a_(b)' }, { text: ')' }],
    },
    {
        source: 'xhttps://example.com',
        spans: [{ kind: 'text', text: 'xhttps://example.com' }],
    },
    {
        source: '![shot](https://example.com/a.png)',
        spans: [{ kind: 'link', text: 'shot' }],
    },
])


describe('markdown inline examples', () => {
    test('code spans match the CommonMark examples', () => {
        cases_check(CASES_CODE)

        expect(paragraph_spans('`a`')).toStrictEqual([span_code('a')])
        expect(paragraph_spans('`a')).toStrictEqual([span_text('`a')])
    })

    test('emphasis and strikethrough match the CommonMark and GFM examples', () => {
        cases_check(CASES_EMPHASIS)

        expect(paragraph_spans('*a')).toStrictEqual([span_text('*a')])
        expect(paragraph_spans('~~a')).toStrictEqual([span_text('~~a')])
        expect(paragraph_spans('group_page_length')).toStrictEqual([span_text('group_page_length')])
        expect(paragraph_spans('_private_name')).toStrictEqual([span_text('_private_name')])
    })

    test('links admit only http, https, and mailto destinations', () => {
        cases_check(CASES_LINK)

        expect(paragraph_spans('[a](/b)')).toStrictEqual([span_text('[a](/b)')])
        expect(paragraph_spans('[a](ftp://b.c)')).toStrictEqual([span_text('[a](ftp://b.c)')])
        expect(url_protocol('https://example.com')).toBe('https:')
        expect(SCHEMES_ALLOWED).not.toContain(url_protocol('file:///etc/passwd'))
    })

    test('an escaped punctuation character renders as itself', () => {
        for (let index = 0; index < PUNCTUATION_ASCII.length; index += 1) {
            const character = PUNCTUATION_ASCII.charAt(index)

            expect(character).toHaveLength(1)
            expect(paragraph_spans(`a\\${character}b`)).toStrictEqual([span_text(`a${character}b`)])
        }

        expect(PUNCTUATION_ASCII).toHaveLength(32)
    })
})

describe('markdown inline properties', () => {
    test('plain prose passes through as one unformatted paragraph', () => {
        const head = text_of(LETTERS, { max: 1, min: 1 })
        const tail = text_of(`${LETTERS},.`, { max: 8, min: 0 })
        const word = fc.tuple(head, tail).map(([first, rest]) => `${first}${rest}`)

        const line = fc.array(word, { maxLength: 6, minLength: 1 }).map((words) => words.join(' '))
        const lines = fc.array(line, { maxLength: 5, minLength: 1 })
        const prose = lines.map((parts) => parts.join('\n'))

        fc.assert(fc.property(prose, (text) => {
            expect(text.length).toBeGreaterThan(0)
            expect(markdown_parse(text)).toStrictEqual([
                { kind: 'paragraph', spans: [span_text(text)] },
            ])
        }))

        expect(markdown_parse('')).toStrictEqual([])
        expect(paragraph_spans('one\ntwo')).toStrictEqual([span_text('one\ntwo')])
    })

    test('a code span keeps its content verbatim', () => {
        const edge = text_of(`${LETTERS}${DIGITS}${PUNCTUATION_CODE}`, { max: 1, min: 1 })
        const middle = text_of(`${LETTERS}${DIGITS}${PUNCTUATION_CODE} `, { max: 20, min: 0 })

        const content = fc
            .tuple(edge, middle, edge)
            .map(([first, inner, last]) => `${first}${inner}${last}`)

        fc.assert(fc.property(content, (text) => {
            expect(text).not.toContain('`')
            expect(paragraph_spans(`\`${text}\``)).toStrictEqual([span_code(text)])
        }))

        expect(paragraph_spans('`*a*`')).toStrictEqual([span_code('*a*')])
        expect(paragraph_spans('`a\\b`')).toStrictEqual([span_code('a\\b')])
    })

    test('snake case names never turn into emphasis', () => {
        const head = text_of(LETTERS_LOWER, { max: 1, min: 1 })
        const tail = text_of(`${LETTERS_LOWER}${DIGITS}`, { max: 6, min: 0 })
        const part = fc.tuple(head, tail).map(([first, rest]) => `${first}${rest}`)

        const name = fc.array(part, { maxLength: 5, minLength: 2 }).map((parts) => parts.join('_'))

        fc.assert(fc.property(name, (text) => {
            expect(text).toContain('_')
            const sentence = `see ${text} here`

            expect(paragraph_spans(sentence)).toStrictEqual([span_text(sentence)])
        }))
    })

    test('every link points at an allowed scheme, whatever the input', () => {
        const source = text_of('[]()<>:/.*_~`\\!hptsjavcrilmo@ \n', { max: 80, min: 0 })

        fc.assert(fc.property(source, (text) => {
            expect(text.length).toBeLessThanOrEqual(80)

            const spans = markdown_parse(text).flatMap((block) => block_spans(block))

            for (let index = 0; index < spans.length; index += 1) {
                const href = spans[index]?.href

                if (href !== undefined) expect(SCHEMES_ALLOWED).toContain(url_protocol(href))
            }
        }))
    })
})

describe('markdown code blocks', () => {
    test('a fenced code block keeps its lines verbatim', () => {
        const line = text_of(`${LETTERS}${DIGITS}${PUNCTUATION_FENCE} `, { max: 30, min: 1 })
        const body = fc.array(line, { maxLength: 6, minLength: 1 }).map((lines) => lines.join('\n'))

        fc.assert(fc.property(body, (text) => {
            expect(text.length).toBeGreaterThan(0)
            expect(markdown_parse(`\`\`\`zig\n${text}\n\`\`\``)).toStrictEqual([
                { kind: 'code', language: 'zig', text },
            ])
        }))

        expect(markdown_parse('```\n*a*\n```')).toStrictEqual([
            { kind: 'code', language: '', text: '*a*' },
        ])

        expect(markdown_parse('```\n  a\n```')).toStrictEqual([
            { kind: 'code', language: '', text: '  a' },
        ])
    })

    test('an unclosed fence runs to the end and a longer fence closes it', () => {
        expect(markdown_parse('```\na\nb')).toStrictEqual([
            { kind: 'code', language: '', text: 'a\nb' },
        ])

        expect(markdown_parse('~~~~\na\n~~~\n~~~~~\nafter')).toMatchObject([
            { kind: 'code', text: 'a\n~~~' },
            { kind: 'paragraph' },
        ])

        expect(markdown_parse('```')).toStrictEqual([{ kind: 'code', language: '', text: '' }])
    })

    test('a heading marker stays literal text', () => {
        expect(markdown_parse('# not a heading')).toStrictEqual([
            { kind: 'paragraph', spans: [span_text('# not a heading')] },
        ])

        expect(markdown_parse('## a\n\nb')).toHaveLength(2)
    })
})

describe('markdown lists and quotes', () => {
    test('an ordered list counts up from its first number', () => {
        const start = fc.integer({ max: 9000, min: 0 })
        const count = fc.integer({ max: 8, min: 1 })

        fc.assert(fc.property(start, count, (first, length) => {
            expect(length).toBeGreaterThan(0)

            const lines: string[] = []

            for (let index = 0; index < length; index += 1) lines.push(`${String(first)}. step`)

            const items = list_items(markdown_parse(lines.join('\n')))

            for (let index = 0; index < items.length; index += 1) {
                expect(items[index]?.marker).toBe(`${String(first + index)}.`)
            }

            expect(items).toHaveLength(length)
        }))

        const items = list_items(markdown_parse('3. a\n7. b'))

        expect(items.map((item) => item.marker)).toStrictEqual(['3.', '4.'])
        expect(items.map((item) => item.spans)).toStrictEqual([[span_text('a')], [span_text('b')]])
    })

    test('indentation nests list items and a blank line ends the list', () => {
        const source = '- one\n  - two\n    - three\n  - four\n- five\n\nafter'
        const items = list_items(markdown_parse(source))

        expect(items.map((item) => item.depth)).toStrictEqual([0, 1, 2, 1, 0])
        expect(items.every((item) => item.marker === undefined)).toBe(true)
        expect(markdown_parse('- one\n\nafter').at(-1)).toMatchObject({ kind: 'paragraph' })
    })

    test('a list interrupts a paragraph only when it can start one', () => {
        expect(markdown_parse('Steps:\n1. open')).toMatchObject([
            { kind: 'paragraph' },
            { kind: 'list' },
        ])

        expect(markdown_parse('The year was\n1999. A good year')).toHaveLength(1)
        expect(markdown_parse('Steps:\n2. open')).toHaveLength(1)
    })

    test('quotes, rules, and a change of bullet split the blocks', () => {
        expect(markdown_parse('> quoted\n> more\n\n---\n- a\n* b')).toMatchObject([
            { kind: 'quote', spans: [{ text: 'quoted\nmore' }] },
            { kind: 'rule' },
            { is_ordered: false, kind: 'list' },
            { is_ordered: false, kind: 'list' },
        ])

        expect(markdown_parse('***')).toStrictEqual([{ kind: 'rule' }])
    })
})


function block_spans(block: MarkdownBlock): readonly MarkdownSpan[] {
    assert(block.kind.length > 0)
    assert(block.kind !== 'list' || block.items.length > 0)

    if (block.kind === 'paragraph') return block.spans
    if (block.kind === 'quote') return block.spans
    if (block.kind === 'list') return block.items.flatMap((item) => item.spans)

    return []
}

function cases_check(cases: readonly SpanCase[]): void {
    assert(cases.length > 0)

    for (let index = 0; index < cases.length; index += 1) {
        const example = cases[index]

        assert(example !== undefined)

        const spans = paragraph_spans(example.source)

        expect(spans).toHaveLength(example.spans.length)
        expect(spans).toMatchObject(example.spans)
    }
}

function list_items(blocks: readonly MarkdownBlock[]): readonly MarkdownItem[] {
    assert(blocks.length > 0)

    const [block] = blocks

    assert(block?.kind === 'list', 'the text did not parse as a list')

    return block.items
}

function paragraph_spans(source: string): readonly MarkdownSpan[] {
    assert(source.length > 0)

    const blocks = markdown_parse(source)
    const [block] = blocks

    assert(blocks.length === 1, `${source} parsed as ${String(blocks.length)} blocks`)
    assert(block?.kind === 'paragraph', `${source} did not parse as a paragraph`)

    return block.spans
}

function span_code(text: string): MarkdownSpan {
    assert(text.length > 0)
    assert(!text.includes('\n'))

    return { href: undefined, is_emphasis: false, is_strike: false, kind: 'code', text }
}

function span_text(text: string): MarkdownSpan {
    assert(text.length > 0)
    assert(!text.startsWith('\n'))

    return { href: undefined, is_emphasis: false, is_strike: false, kind: 'text', text }
}

function text_of(alphabet: string, length: LengthRange): fc.Arbitrary<string> {
    assert(alphabet.length > 0)
    assert(length.min <= length.max)

    const character = fc
        .integer({ max: alphabet.length - 1, min: 0 })
        .map((index) => alphabet.charAt(index))

    const characters = fc.array(character, { maxLength: length.max, minLength: length.min })

    return characters.map((parts) => parts.join(''))
}

function url_protocol(href: string): string {
    assert(href.length > 0)

    const url = new URL(href)

    assert(url.protocol.endsWith(':'))

    return url.protocol
}
