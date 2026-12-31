import { assert } from '../lib/assert'
import { INPUT_LENGTH_MAX, ISSUE_LABEL_COUNT_MAX } from './limits'
import { has_phrase, is_word_point } from './text_rules'
import type { LabelName } from './issue'


export interface SearchQuery {
    readonly excluded: readonly string[]
    readonly included: string
    readonly literal: string | undefined
}


const MARK_EXCLUDED = '-'
const MARK_OPTION = '--'
const TEXT_COUNT_FIXED = 2
const TEXT_COUNT_MAX = ISSUE_LABEL_COUNT_MAX + TEXT_COUNT_FIXED


export function is_query_empty(query: SearchQuery): boolean {
    assert(query.excluded.length <= INPUT_LENGTH_MAX)
    assert(query.included === query.included.trim())

    if (query.excluded.length > 0) return false

    return query.included.length === 0
}

export function is_query_match(
    query: SearchQuery,
    texts: readonly string[],
    labels: readonly LabelName[],
): boolean {
    assert(query.excluded.length > 0 || query.literal === query.included)
    assert(texts.length > 0)
    assert(texts.length + labels.length <= TEXT_COUNT_MAX)

    if (is_text_held(texts, query.literal)) return true
    if (query.excluded.length === 0) return false
    if (is_query_excluding(query, texts)) return false
    if (is_query_excluding(query, labels)) return false

    return is_text_held(texts, query.included)
}

export function query_parse(text: string): SearchQuery {
    assert(text.length <= INPUT_LENGTH_MAX)

    const words = words_of(text)
    const excluded = words.filter((word) => is_word_excluded(word))
    const plain = words.filter((word) => !is_word_excluded(word))

    assert(excluded.length + plain.length === words.length)

    return {
        excluded: excluded.map((word) => word.slice(MARK_EXCLUDED.length)),
        included: plain.join(' '),
        literal: literal_of(words),
    }
}

function is_query_excluding(query: SearchQuery, texts: readonly string[]): boolean {
    assert(query.excluded.length <= INPUT_LENGTH_MAX)
    assert(texts.length <= TEXT_COUNT_MAX)

    const lower = texts.map((text) => text.toLowerCase())

    return query.excluded.some((phrase) => lower.some((text) => has_phrase({ phrase, text })))
}

function is_text_held(texts: readonly string[], held: string | undefined): boolean {
    assert(texts.length <= TEXT_COUNT_MAX)
    assert(held === undefined || held === held.trim())

    if (held === undefined) return false

    return texts.some((text) => text.toLowerCase().includes(held))
}

function is_word_excluded(word: string): boolean {
    assert(word.length > 0)
    assert(word.isWellFormed())

    if (!word.startsWith(MARK_EXCLUDED)) return false
    if (word.startsWith(MARK_OPTION)) return false

    return Array.from(word, (point) => is_word_point(point.codePointAt(0))).includes(true)
}

function literal_of(words: readonly string[]): string | undefined {
    assert(words.length <= INPUT_LENGTH_MAX)
    assert(!words.includes(''))

    const [first] = words

    if (first === undefined) return ''
    if (is_word_excluded(first)) return undefined

    return words.join(' ')
}

function space_plain(point: string): string {
    assert(point.length > 0)
    assert(point.isWellFormed())

    if (point.trim().length === 0) return ' '

    return point
}

function words_of(text: string): readonly string[] {
    assert(text.length <= INPUT_LENGTH_MAX)

    const lower = text.toWellFormed().toLowerCase()
    const spaced = Array.from(lower, space_plain).join('')
    const words = spaced.split(' ').filter((word) => word.length > 0)

    assert(words.length <= INPUT_LENGTH_MAX)

    if (words.at(-1) === MARK_EXCLUDED) return words.slice(0, -1)

    return words
}
