import { assert } from '../lib/assert'
import { MARKDOWN_LENGTH_MAX, run_length, spans_parse } from './markdown_inline'
import type { MarkdownSpan } from './markdown_inline'


export interface MarkdownItem {
    readonly depth: number
    readonly marker: string | undefined
    readonly spans: readonly MarkdownSpan[]
}

export type MarkdownBlock =
    | {
        readonly is_ordered: boolean
        readonly items: readonly MarkdownItem[]
        readonly kind: 'list'
    }
    | {
        readonly kind: 'code'
        readonly language: string
        readonly text: string
    }
    | {
        readonly kind: 'paragraph' | 'quote'
        readonly spans: readonly MarkdownSpan[]
    }
    | {
        readonly kind: 'rule'
    }

interface BlockParse {
    readonly block: MarkdownBlock | undefined
    readonly next: number
}

export interface Fence {
    readonly indent: number
    readonly language: string
    readonly length: number
    readonly marker: string
}

interface ItemDraft {
    readonly depth: number
    readonly lines: readonly string[]
    readonly marker: string | undefined
}

interface ItemStart {
    readonly content: string
    readonly indent: number
    readonly kind: string
    readonly number: number | undefined
    readonly offset: number
}

interface ItemNumbering {
    readonly counters: readonly (number | undefined)[]
    readonly marker: string | undefined
}

interface ListCursor {
    readonly counters: readonly (number | undefined)[]
    readonly items: readonly ItemDraft[]
    readonly levels: readonly number[]
}

interface ListInput {
    readonly cursor: ListCursor
    readonly first: ItemStart
    readonly is_blank_pending: boolean
    readonly line: string
}

type ListStep =
    | {
        readonly cursor: ListCursor
        readonly kind: 'next'
    }
    | {
        readonly kind: 'blank' | 'end'
    }


const BULLETS = '*+-'
const DEPTH_MAX = 4
const FENCE_INDENT_MAX = 3
const FENCE_LENGTH_MIN = 3
const ITEM_SPACES_MAX = 4
const PATTERN_BLANK = /^ *$/v
const PATTERN_INDENT = /^ */v
const PATTERN_ORDERED = /^\d{1,9}[\).]/v
const PATTERN_QUOTE = /^ {0,3}> ?(?<content>.*)$/v
const PATTERN_RULE = /^ {0,3}(?:(?:- *){3,}|(?:_ *){3,}|(?:\* *){3,})$/v
const STEP_BLANK: ListStep = Object.freeze({ kind: 'blank' })
const STEP_END: ListStep = Object.freeze({ kind: 'end' })
const TOP_INDENT_MAX = 3


export function markdown_parse(text: string): readonly MarkdownBlock[] {
    assert(Number.isSafeInteger(text.length))

    if (text.length > MARKDOWN_LENGTH_MAX) return [block_plain(text)]

    const lines = text.split('\n')
    const blocks: MarkdownBlock[] = []
    let index = 0

    assert(lines.length > 0)

    for (let step = 0; step < lines.length; step += 1) {
        if (index >= lines.length) break

        const parsed = block_parse(lines, index)

        assert(parsed.next > index)

        if (parsed.block !== undefined) blocks.push(parsed.block)

        index = parsed.next
    }

    assert(index >= lines.length)
    assert(blocks.length <= lines.length)

    return blocks
}

export function fence_open(line: string): Fence | undefined {
    assert(!line.includes('\n'))

    const indent = line_indent(line)
    const marker = line.charAt(indent)

    if (marker !== '`') {
        if (marker !== '~') return undefined
    }

    const length = run_length(line, indent)
    const information = line.slice(indent + length).trim()

    if (length < FENCE_LENGTH_MIN) return undefined

    if (marker === '`') {
        if (information.includes('`')) return undefined
    }

    const language = information.split(' ', 1)[0] ?? ''
    const fence: Fence = { indent, language, length, marker }

    assert(fence.length >= FENCE_LENGTH_MIN)

    return fence
}

export function is_blank_line(line: string): boolean {
    assert(!line.includes('\n'))

    return PATTERN_BLANK.test(line)
}

export function is_fence_close(line: string, fence: Fence): boolean {
    assert(!line.includes('\n'))
    assert(fence.marker.length === 1)

    const trimmed = line.slice(line_indent(line), line.length - spaces_trailing(line))

    if (trimmed.length < fence.length) return false
    if (trimmed !== fence.marker.repeat(trimmed.length)) return false

    return line_indent(line) <= fence.indent + FENCE_INDENT_MAX
}

function block_parse(lines: readonly string[], index: number): BlockParse {
    assert(index < lines.length)

    const parsed = block_parse_line(lines, index, line_at(lines, index))

    assert(parsed.next > index)

    return parsed
}

function block_parse_line(lines: readonly string[], index: number, line: string): BlockParse {
    assert(line === lines[index])

    if (PATTERN_BLANK.test(line)) return { block: undefined, next: index + 1 }

    const fence = fence_open(line)

    if (fence !== undefined) return code_parse(lines, index, fence)
    if (PATTERN_RULE.test(line)) return { block: { kind: 'rule' }, next: index + 1 }
    if (PATTERN_QUOTE.test(line)) return quote_parse(lines, index)

    const item = item_start(line)

    if (is_list_start(item)) return list_parse(lines, index, item)

    return paragraph_parse(lines, index)
}

function block_plain(text: string): MarkdownBlock {
    assert(text.length > MARKDOWN_LENGTH_MAX)
    assert(Number.isSafeInteger(text.length))

    return {
        kind: 'paragraph',
        spans: [{ href: undefined, is_emphasis: false, is_strike: false, kind: 'text', text }],
    }
}

function code_parse(lines: readonly string[], start: number, fence: Fence): BlockParse {
    assert(start < lines.length)
    assert(fence.length >= FENCE_LENGTH_MIN)

    const content: string[] = []
    let next = lines.length

    for (let index = start + 1; index < lines.length; index += 1) {
        const line = line_at(lines, index)

        if (is_fence_close(line, fence)) {
            next = index + 1

            break
        }

        content.push(line_dedent(line, fence.indent))
    }

    const text = content.join('\n')
    const block: MarkdownBlock = { kind: 'code', language: fence.language, text }

    assert(next > start)

    return { block, next }
}

function continuation_step(input: ListInput): ListStep {
    assert(input.cursor.items.length > 0)
    assert(!PATTERN_BLANK.test(input.line))

    const last = input.cursor.items.at(-1)
    const offset = input.cursor.levels.at(-1)

    assert(last !== undefined)
    assert(offset !== undefined)

    if (input.is_blank_pending) {
        if (line_indent(input.line) < offset) return STEP_END
    }

    const text = line_dedent(input.line, offset)
    const added = continuation_lines(text, input.is_blank_pending)
    const item: ItemDraft = { ...last, lines: [...last.lines, ...added] }
    const items = [...input.cursor.items.slice(0, -1), item]

    assert(items.length === input.cursor.items.length)

    return { cursor: { ...input.cursor, items }, kind: 'next' }
}

function continuation_lines(text: string, is_blank_pending: boolean): readonly string[] {
    assert(!text.includes('\n'))
    assert(typeof is_blank_pending === 'boolean')

    if (is_blank_pending) return ['', text]

    return [text]
}

function is_block_start(line: string): boolean {
    assert(!line.includes('\n'))

    if (fence_open(line) !== undefined) return true
    if (PATTERN_RULE.test(line)) return true

    return PATTERN_QUOTE.test(line)
}

function is_list_start(item: ItemStart | undefined): item is ItemStart {
    assert(item === undefined || item.offset > item.indent)

    if (item === undefined) return false

    return item.indent <= TOP_INDENT_MAX
}

function is_paragraph_end(line: string): boolean {
    assert(!line.includes('\n'))

    if (PATTERN_BLANK.test(line)) return true
    if (is_block_start(line)) return true

    const item = item_start(line)

    if (!is_list_start(item)) return false
    if (item.content.length === 0) return false

    return item.number === undefined || item.number === 1
}

function item_depth(levels: readonly number[], indent: number): number {
    assert(levels.length <= DEPTH_MAX)
    assert(indent >= 0)

    let depth = levels.length

    for (let index = levels.length - 1; index >= 0; index -= 1) {
        if (indent >= (levels[index] ?? 0)) break

        depth = index
    }

    const capped = Math.min(depth, DEPTH_MAX - 1)

    assert(capped >= 0)

    return capped
}

function item_finish(draft: ItemDraft): MarkdownItem {
    assert(draft.depth < DEPTH_MAX)
    assert(draft.lines.length > 0)

    const spans = spans_parse(draft.lines.join('\n').trimEnd())

    return { depth: draft.depth, marker: draft.marker, spans }
}

function item_numbering(
    counters: readonly (number | undefined)[],
    depth: number,
    item: ItemStart,
): ItemNumbering {
    assert(depth < DEPTH_MAX)
    assert(counters.length <= DEPTH_MAX)
    assert(item.offset > item.indent)

    const kept: (number | undefined)[] = []

    for (let index = 0; index < depth; index += 1) {
        kept.push(counters[index])
    }

    if (item.number === undefined) return { counters: kept, marker: undefined }

    const number = counters[depth] ?? item.number
    const marker = `${String(number)}${item.kind}`

    assert(kept.length === depth)

    return { counters: [...kept, number + 1], marker }
}

function item_start(line: string): ItemStart | undefined {
    assert(!line.includes('\n'))

    if (PATTERN_RULE.test(line)) return undefined

    const indent = line_indent(line)
    const marker = marker_text(line.slice(indent))

    if (marker === undefined) return undefined

    const rest = line.slice(indent + marker.length)

    if (rest.length > 0) {
        if (!rest.startsWith(' ')) return undefined
    }

    const spaces = Math.min(ITEM_SPACES_MAX, line_indent(rest))

    const item: ItemStart = {
        content: rest.slice(spaces),
        indent,
        kind: marker.slice(-1),
        number: marker_number(marker),
        offset: indent + marker.length + Math.max(1, spaces),
    }

    assert(item.offset > item.indent)

    return item
}

function item_step(input: ListInput, item: ItemStart): ListStep {
    assert(input.cursor.levels.length <= DEPTH_MAX)
    assert(item.offset > item.indent)

    const depth = item_depth(input.cursor.levels, item.indent)

    if (depth === 0) {
        if (item.kind !== input.first.kind) return STEP_END
    }

    const numbering = item_numbering(input.cursor.counters, depth, item)
    const draft: ItemDraft = { depth, lines: [item.content], marker: numbering.marker }
    const levels = [...input.cursor.levels.slice(0, depth), item.offset]

    const cursor: ListCursor = {
        counters: numbering.counters,
        items: [...input.cursor.items, draft],
        levels,
    }

    assert(levels.length <= DEPTH_MAX)

    return { cursor, kind: 'next' }
}

function line_at(lines: readonly string[], index: number): string {
    assert(lines.length > 0)
    assert(index >= 0)

    const line = lines[index]

    assert(line !== undefined, `line ${String(index)} is past the end of the text`)

    return line
}

function line_dedent(line: string, count: number): string {
    assert(!line.includes('\n'))
    assert(count >= 0)

    const dedented = line.slice(Math.min(count, line_indent(line)))

    assert(dedented.length <= line.length)

    return dedented
}

function line_indent(line: string): number {
    assert(!line.includes('\n'))

    const indent = PATTERN_INDENT.exec(line)?.[0].length ?? 0

    assert(indent <= line.length)

    return indent
}

function list_cursor(step: ListStep, cursor: ListCursor): ListCursor {
    assert(step.kind !== 'end')
    assert(cursor.levels.length <= DEPTH_MAX)

    if (step.kind === 'next') return step.cursor

    return cursor
}

function list_parse(lines: readonly string[], start: number, first: ItemStart): BlockParse {
    assert(start < lines.length)
    assert(first.indent <= TOP_INDENT_MAX)

    let cursor: ListCursor = { counters: [], items: [], levels: [] }
    let is_blank_pending = false
    let next = lines.length

    for (let index = start; index < lines.length; index += 1) {
        const step = list_step({ cursor, first, is_blank_pending, line: line_at(lines, index) })

        if (step.kind === 'end') {
            next = index

            break
        }

        cursor = list_cursor(step, cursor)
        is_blank_pending = step.kind === 'blank'
    }

    const block: MarkdownBlock = {
        is_ordered: first.number !== undefined,
        items: cursor.items.map((draft) => item_finish(draft)),
        kind: 'list',
    }

    assert(next > start)
    assert(cursor.items.length > 0)

    return { block, next }
}

function list_step(input: ListInput): ListStep {
    assert(!input.line.includes('\n'))
    assert(input.cursor.items.length > 0 || !input.is_blank_pending)

    if (PATTERN_BLANK.test(input.line)) return STEP_BLANK

    const item = item_start(input.line)

    if (item !== undefined) return item_step(input, item)
    if (is_block_start(input.line)) return STEP_END

    const step = continuation_step(input)

    assert(step.kind !== 'blank')

    return step
}

function marker_number(marker: string): number | undefined {
    assert(marker.length > 0)

    if (BULLETS.includes(marker)) return undefined

    const number = Number(marker.slice(0, -1))

    assert(Number.isSafeInteger(number))

    return number
}

function marker_text(text: string): string | undefined {
    assert(!text.includes('\n'))

    const character = text.charAt(0)

    if (character.length === 0) return undefined
    if (BULLETS.includes(character)) return character

    const marker = PATTERN_ORDERED.exec(text)?.[0]

    assert(marker === undefined || marker.length > 1)

    return marker
}

function paragraph_parse(lines: readonly string[], start: number): BlockParse {
    assert(start < lines.length)

    const content = [line_at(lines, start)]
    let next = lines.length

    for (let index = start + 1; index < lines.length; index += 1) {
        const line = line_at(lines, index)

        if (is_paragraph_end(line)) {
            next = index

            break
        }

        content.push(line)
    }

    const block: MarkdownBlock = { kind: 'paragraph', spans: spans_parse(content.join('\n')) }

    assert(next > start)

    return { block, next }
}

function quote_parse(lines: readonly string[], start: number): BlockParse {
    assert(start < lines.length)

    const content: string[] = []
    let next = lines.length

    for (let index = start; index < lines.length; index += 1) {
        const groups = PATTERN_QUOTE.exec(line_at(lines, index))?.groups

        if (groups === undefined) {
            next = index

            break
        }

        content.push(groups['content'] ?? '')
    }

    const block: MarkdownBlock = { kind: 'quote', spans: spans_parse(content.join('\n')) }

    assert(next > start)

    return { block, next }
}

function spaces_trailing(line: string): number {
    assert(!line.includes('\n'))

    let count = 0

    for (let index = line.length - 1; index >= 0; index -= 1) {
        if (line.charAt(index) !== ' ') break

        count += 1
    }

    assert(count <= line.length)

    return count
}
