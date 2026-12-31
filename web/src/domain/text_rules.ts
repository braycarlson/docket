import { assert } from '../lib/assert'
import {
    COMMENT_LENGTH_MAX,
    DESCRIPTION_LENGTH_MAX,
    LABEL_NAME_LENGTH_MAX,
    PHRASE_COUNT_MAX,
    PROJECT_NAME_LENGTH_MAX,
    TITLE_LENGTH_MAX,
} from './limits'
import { prose_of } from './prose'
import type { LabelName } from './issue'


export type TextField = 'comment' | 'description' | 'label' | 'project_name' | 'title'

export interface PhraseSearch {
    readonly phrase: string
    readonly text: string
}

export interface TextProblem {
    readonly field: TextField
    readonly message: string
}

interface TextSpan {
    readonly end: number
    readonly start: number
}


export const PHRASES_FILLER: readonly string[] = Object.freeze([
    'additionally',
    'basically',
    'bolster',
    'comprehensive',
    'crucial',
    'delve',
    'elucidate',
    'essentially',
    'furthermore',
    'game changer',
    'garner',
    'great question',
    'groundbreaking',
    'i hope this helps',
    'in conclusion',
    'in summary',
    'innovative',
    'intricate',
    'it is important to note',
    'it is worth noting',
    'it\'s important to note',
    'it\'s worth noting',
    'let me know',
    'leverage',
    'literally',
    'meticulous',
    'meticulously',
    'moreover',
    'needless to say',
    'notably',
    'noteworthy',
    'pivotal',
    'please note',
    'remarkable',
    'robust',
    'seamless',
    'seamlessly',
    'streamline',
    'tapestry',
    'testament',
    'transformative',
    'unveil',
    'utilize',
])

export const TEXT_UNITS_MAX = 65_536

const POINT_DASH_EM = 0x20_14
const POINT_DASH_EN = 0x20_13
const POINT_QUOTE_CURLY = 0x20_19
const CHARACTER_DASH_EM = String.fromCodePoint(POINT_DASH_EM)
const CHARACTER_DASH_EN = String.fromCodePoint(POINT_DASH_EN)
const CHARACTER_QUOTE_CURLY = String.fromCodePoint(POINT_QUOTE_CURLY)
const DETAIL_BOLD = 'has bold markers; remove them.'
const DETAIL_CONTROL = 'has a control character.'
const DETAIL_DASH_EM = 'has an em dash; use a comma, colon, or period.'
const DETAIL_DASH_EN = 'has an en dash; use "to" or a hyphen.'
const DETAIL_EMOJI = 'has an emoji; remove it.'
const DETAIL_EMPTY = 'is empty.'
const DETAIL_HEADING = 'has a heading; write plain sentences.'
const DETAIL_LINE = 'is one line.'
const DETAIL_PERIOD = 'ends with a period; remove it.'
const DETAIL_SPACE = 'starts or ends with a space.'

const FIELD_NAMES: Readonly<Record<TextField, string>> = Object.freeze({
    comment: 'Comment',
    description: 'Description',
    label: 'Label',
    project_name: 'Project name',
    title: 'Title',
})

const MARKER_BOLD = '**'
const MESSAGE_LABEL = 'Label uses lowercase letters, digits, and hyphens, starting with a letter.'
const PATTERN_CONTROL = /[\p{Cc}--\n]/v
const PATTERN_EMOJI = /\p{Extended_Pictographic}/v
const PATTERN_HEADING = /^#{1,6}\s/mv
const PATTERN_LABEL = /^[a-z][\d\-a-z]*$/v
const PATTERN_WORD_CHARACTER = /[\p{L}\p{N}]/v
const POINT_BMP_MAX = 0xFF_FF
const UNIT_SURROGATE_LOW_FIRST = 0xDC_00
const UNIT_SURROGATE_LOW_LAST = 0xDF_FF
const UNITS_PER_PAIR = 2


export function comment_check(text: string): TextProblem | undefined {
    assert(text.length <= TEXT_UNITS_MAX)
    assert(Number.isSafeInteger(text.length))

    if (text.trim().length === 0) return problem_detail('comment', DETAIL_EMPTY)

    return prose_check('comment', text, COMMENT_LENGTH_MAX)
}

export function description_check(text: string): TextProblem | undefined {
    assert(text.length <= TEXT_UNITS_MAX)
    assert(Number.isSafeInteger(text.length))

    if (text.length === 0) return undefined

    return prose_check('description', text, DESCRIPTION_LENGTH_MAX)
}

export function has_phrase(search: PhraseSearch): boolean {
    assert(search.text.length <= TEXT_UNITS_MAX)
    assert(search.phrase.length > 0)

    const { phrase, text } = search
    let start = text.indexOf(phrase)

    for (let step = 0; step <= text.length; step += 1) {
        if (start === -1) return false
        if (is_phrase_bounded(text, { end: start + phrase.length, start })) return true

        start = text.indexOf(phrase, start + 1)
    }

    return false
}

export function is_label_name(text: string): text is LabelName {
    assert(text.length <= TEXT_UNITS_MAX)
    assert(PATTERN_LABEL.flags.includes('v'))

    return label_check(text) === undefined
}

export function is_word_point(point: number | undefined): boolean {
    assert(point === undefined || point >= 0)
    assert(PATTERN_WORD_CHARACTER.flags.includes('v'))

    if (point === undefined) return false

    return PATTERN_WORD_CHARACTER.test(String.fromCodePoint(point))
}

export function label_check(text: string): TextProblem | undefined {
    assert(text.length <= TEXT_UNITS_MAX)
    assert(PATTERN_LABEL.flags.includes('v'))

    const length = text_length(text)

    if (length === 0) return problem_detail('label', DETAIL_EMPTY)

    if (length > LABEL_NAME_LENGTH_MAX) return problem_length('label', text, LABEL_NAME_LENGTH_MAX)

    if (PATTERN_LABEL.test(text)) return undefined

    return { field: 'label', message: MESSAGE_LABEL }
}

export function label_name_from(text: string): LabelName {
    assert(text.length <= LABEL_NAME_LENGTH_MAX)
    assert(is_label_name(text), `${text} is not a label name`)

    return text
}

export function project_name_check(text: string): TextProblem | undefined {
    assert(text.length <= TEXT_UNITS_MAX)
    assert(Number.isSafeInteger(text.length))

    return line_check('project_name', text, PROJECT_NAME_LENGTH_MAX)
}

export function text_length(text: string): number {
    assert(text.length <= TEXT_UNITS_MAX)
    assert(Number.isSafeInteger(text.length))

    let pairs = 0

    for (let index = 1; index < text.length; index += 1) {
        const point = text.codePointAt(index - 1) ?? 0

        if (point > POINT_BMP_MAX) pairs += 1
    }

    assert(pairs * UNITS_PER_PAIR <= text.length)

    return text.length - pairs
}

export function title_check(text: string): TextProblem | undefined {
    assert(text.length <= TEXT_UNITS_MAX)
    assert(Number.isSafeInteger(text.length))

    const line_problem = line_check('title', text, TITLE_LENGTH_MAX)

    if (line_problem !== undefined) return line_problem

    const filler_problem = filler_check('title', text)

    if (filler_problem !== undefined) return filler_problem
    if (text.endsWith('.')) return problem_detail('title', DETAIL_PERIOD)

    return undefined
}

function filler_check(field: TextField, text: string): TextProblem | undefined {
    assert(field !== 'label')
    assert(field !== 'project_name')
    assert(text.length <= TEXT_UNITS_MAX)
    assert(text.length > 0)

    const filler = filler_find(text)

    if (filler === undefined) return undefined

    return problem_detail(field, `uses the filler "${filler}"; cut it.`)
}

function filler_find(text: string): string | undefined {
    assert(text.length <= TEXT_UNITS_MAX)
    assert(PHRASES_FILLER.length <= PHRASE_COUNT_MAX)

    const lower = text.toLowerCase().replaceAll(CHARACTER_QUOTE_CURLY, '\'')

    for (let index = 0; index < PHRASES_FILLER.length; index += 1) {
        const phrase = PHRASES_FILLER[index]

        assert(phrase !== undefined)

        if (has_phrase({ phrase, text: lower })) return phrase
    }

    return undefined
}

function is_phrase_bounded(text: string, span: TextSpan): boolean {
    assert(span.start >= 0)
    assert(span.end <= text.length)

    if (is_word_point(point_before(text, span.start))) return false

    return !is_word_point(text.codePointAt(span.end))
}

function point_before(text: string, index: number): number | undefined {
    assert(index >= 0)
    assert(index <= text.length)

    if (index === 0) return undefined

    const unit = text.codePointAt(index - 1)

    assert(unit !== undefined)
    assert(unit <= POINT_BMP_MAX, `index ${String(index)} splits a surrogate pair`)

    if (index < UNITS_PER_PAIR) return unit
    if (!is_surrogate_low(unit)) return unit

    const pair = text.codePointAt(index - UNITS_PER_PAIR)

    assert(pair !== undefined)

    if (pair <= POINT_BMP_MAX) return unit

    return pair
}

function is_surrogate_low(unit: number): boolean {
    assert(Number.isSafeInteger(unit))
    assert(unit >= 0)

    if (unit < UNIT_SURROGATE_LOW_FIRST) return false

    return unit <= UNIT_SURROGATE_LOW_LAST
}

function line_check(field: TextField, text: string, length_max: number): TextProblem | undefined {
    assert(text.length <= TEXT_UNITS_MAX)
    assert(length_max > 0)

    const length = text_length(text)

    if (length === 0) return problem_detail(field, DETAIL_EMPTY)
    if (length > length_max) return problem_length(field, text, length_max)
    if (text.includes('\n')) return problem_detail(field, DETAIL_LINE)
    if (text.trim() !== text) return problem_detail(field, DETAIL_SPACE)

    return style_check(field, text)
}

function problem_detail(field: TextField, detail: string): TextProblem {
    assert(detail.length > 0)
    assert(detail.endsWith('.'))

    return { field, message: `${FIELD_NAMES[field]} ${detail}` }
}

function problem_length(field: TextField, text: string, length_max: number): TextProblem {
    assert(text.length <= TEXT_UNITS_MAX)
    assert(length_max > 0)

    const length = text_length(text)

    assert(length > length_max)

    const detail = `is ${String(length)} characters; the limit is ${String(length_max)}.`

    return problem_detail(field, detail)
}

function prose_check(field: TextField, text: string, length_max: number): TextProblem | undefined {
    assert(text.length <= TEXT_UNITS_MAX)
    assert(length_max > 0)

    const length = text_length(text)

    if (length > length_max) return problem_length(field, text, length_max)

    const prose = prose_of(text)

    if (PATTERN_HEADING.test(prose)) return problem_detail(field, DETAIL_HEADING)
    if (prose.includes(MARKER_BOLD)) return problem_detail(field, DETAIL_BOLD)

    const style_problem = style_check(field, text)

    if (style_problem !== undefined) return style_problem

    return filler_check(field, text)
}

function style_check(field: TextField, text: string): TextProblem | undefined {
    assert(text.length <= TEXT_UNITS_MAX)
    assert(text.length > 0)

    if (PATTERN_CONTROL.test(text)) return problem_detail(field, DETAIL_CONTROL)
    if (text.includes(CHARACTER_DASH_EM)) return problem_detail(field, DETAIL_DASH_EM)
    if (text.includes(CHARACTER_DASH_EN)) return problem_detail(field, DETAIL_DASH_EN)
    if (PATTERN_EMOJI.test(text)) return problem_detail(field, DETAIL_EMOJI)

    return undefined
}
