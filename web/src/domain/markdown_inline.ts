import { assert } from '../lib/assert'


export type MarkdownSpanKind = 'code' | 'link' | 'text'

export interface MarkdownSpan {
    readonly href: string | undefined
    readonly is_emphasis: boolean
    readonly is_strike: boolean
    readonly kind: MarkdownSpanKind
    readonly text: string
}

type Delimiter = '*' | '_' | '~'

type TokenKind = MarkdownSpanKind | 'delimiter'

interface Destination {
    readonly next: number
    readonly url: string
}

interface Flanking {
    readonly is_after_punctuation: boolean
    readonly is_after_space: boolean
    readonly is_before_punctuation: boolean
    readonly is_before_space: boolean
    readonly is_left: boolean
    readonly is_right: boolean
}

interface LinkParts {
    readonly href: string
    readonly text: string
}

interface Marks {
    readonly consumed: readonly boolean[]
    readonly emphasis: readonly boolean[]
    readonly strike: readonly boolean[]
}

interface Pair {
    readonly closer: number
    readonly is_strike: boolean
    readonly opener: number
}

interface Run {
    readonly index: number
    readonly length: number
}

interface Side {
    readonly is_punctuation: boolean
    readonly is_space: boolean
}

interface SidePair {
    readonly far: Side
    readonly near: Side
}

interface Neighbors {
    readonly after: Side
    readonly before: Side
}

interface Token {
    readonly can_close: boolean
    readonly can_open: boolean
    readonly delimiter: Delimiter | undefined
    readonly href: string | undefined
    readonly kind: TokenKind
    readonly text: string
}

interface Scan {
    readonly literal: string
    readonly next: number
    readonly token: Token | undefined
}


export const MARKDOWN_LENGTH_MAX = 8192

const DELIMITERS = '*_~'
const EMPHASIS_LENGTH = 1
const LINK_LENGTH_MAX = 2048
const PATTERN_AUTOLINK = /^<(?<url>[a-z][\d+\-.a-z]{1,31}:[^\s<>]*)>/iv
const PATTERN_PUNCTUATION = /[\p{P}\p{S}]/v
const PATTERN_WHITESPACE = /\s/v
const PUNCTUATION_ASCII = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~'
const SCHEMES: readonly string[] = Object.freeze(['http:', 'https:', 'mailto:'])
const STRIKE_LENGTH = 2
const URL_PRECEDERS = '(*_~'
const URL_PREFIXES: readonly string[] = Object.freeze(['http://', 'https://'])
const URL_TRAILERS = '!"\'*,.:;?_~'


export function code_span_end(text: string, index: number): number {
    assert(text.charAt(index) === '`')
    assert(index < text.length)

    const length = run_length(text, index)
    const close = code_close(text, { index: index + length, length })

    if (close === -1) return -1

    assert(close > index)

    return close + length
}

export function run_length(text: string, index: number): number {
    assert(index >= 0)
    assert(index < text.length)

    const character = text.charAt(index)
    let length = 0

    for (let position = index; position < text.length; position += 1) {
        if (text.charAt(position) !== character) break

        length += 1
    }

    assert(length >= 1)

    return length
}

export function spans_parse(text: string): readonly MarkdownSpan[] {
    assert(text.length <= MARKDOWN_LENGTH_MAX)

    const tokens = tokens_scan(text)
    const spans = spans_build(tokens, marks_resolve(tokens))

    assert(spans.length <= text.length)

    return spans
}

function autolink_scan(text: string, index: number): Scan {
    assert(text.charAt(index) === '<')

    const window = text.slice(index, index + LINK_LENGTH_MAX)
    const url = PATTERN_AUTOLINK.exec(window)?.groups?.['url']

    if (url === undefined) return scan_literal('<', index + 1)

    const href = href_check(url)

    if (href === undefined) return scan_literal('<', index + 1)

    const next = index + url.length + '<>'.length

    assert(next <= text.length)

    return { literal: '', next, token: token_link({ href, text: url }) }
}

function bracket_close(text: string, index: number): number {
    assert(text.charAt(index) === '[')

    const end = Math.min(text.length, index + LINK_LENGTH_MAX)
    let close = -1
    let depth = 0
    let is_escaped = false

    for (let position = index; position < end; position += 1) {
        if (is_escaped) {
            is_escaped = false
        } else {
            const character = text.charAt(position)

            is_escaped = character === '\\'
            depth += bracket_delta(character)
        }

        if (depth === 0) close = position
        if (close !== -1) break
    }

    assert(close === -1 || close > index)

    return close
}

function bracket_delta(character: string): number {
    assert(character.length === 1)

    if (character === '[') return 1
    if (character === ']') return -1

    return 0
}

function code_content(raw: string): string {
    assert(raw.length <= MARKDOWN_LENGTH_MAX)

    const content = raw.replaceAll('\n', ' ')

    if (!content.startsWith(' ')) return content
    if (!content.endsWith(' ')) return content
    if (content.trim().length === 0) return content

    const stripped = content.slice(1, -1)

    assert(stripped.length === content.length - '  '.length)

    return stripped
}

function code_scan(text: string, index: number): Scan {
    assert(text.charAt(index) === '`')

    const fence = '`'.repeat(run_length(text, index))
    const close = code_close(text, { index: index + fence.length, length: fence.length })

    if (close === -1) return scan_literal(fence, index + fence.length)

    const content = code_content(text.slice(index + fence.length, close))
    const next = close + fence.length

    assert(next <= text.length)

    return { literal: '', next, token: token_code(content) }
}

function delimiter_length(delimiter: Delimiter): number {
    assert(delimiter.length === 1)
    assert(DELIMITERS.includes(delimiter))

    if (delimiter === '~') return STRIKE_LENGTH

    return EMPHASIS_LENGTH
}

function delimiter_scan(text: string, index: number): Scan {
    assert(index < text.length)

    const delimiter = text.charAt(index)

    assert(is_delimiter(delimiter))

    const length = run_length(text, index)
    const run = delimiter.repeat(length)

    if (length !== delimiter_length(delimiter)) return scan_literal(run, index + length)

    const after = side_of(text.charAt(index + length))
    const before = side_of(text.charAt(index - 1))
    const token = token_delimiter(run, flanking_of({ after, before }))

    assert(token.text.length === length)

    return { literal: '', next: index + length, token }
}

function destination_bare_end(text: string, start: number): number {
    assert(start <= text.length)

    const limit = Math.min(text.length, start + LINK_LENGTH_MAX)
    let depth = 0
    let end = -1

    for (let position = start; position < limit; position += 1) {
        const character = text.charAt(position)

        if (character === '(') {
            depth += 1
        } else if (character === ')') {
            depth -= 1
        } else {
            assert(character.length === 1)
        }

        if (depth < 0) end = position
        if (PATTERN_WHITESPACE.test(character)) end = position
        if (end !== -1) break
    }

    assert(end < limit)

    return end
}

function destination_end(text: string, start: number): number {
    assert(start <= text.length)

    const limit = Math.min(text.length, start + LINK_LENGTH_MAX)

    if (text.charAt(start) !== '<') return destination_bare_end(text, start)

    const close = text.indexOf('>', start)

    if (close === -1) return -1
    if (close >= limit) return -1
    if (text.slice(start, close).includes('\n')) return -1

    assert(close > start)

    return close + 1
}

function destination_scan(text: string, index: number): Destination | undefined {
    assert(text.charAt(index - 1) === '(')

    const start = space_skip(text, index)
    const end = destination_end(text, start)

    if (end === -1) return undefined

    const titled = title_skip(text, space_skip(text, end))

    if (titled === -1) return undefined

    const close = space_skip(text, titled)

    if (text.charAt(close) !== ')') return undefined

    const url = destination_url(text.slice(start, end))

    assert(close < text.length)

    return { next: close + 1, url }
}

function destination_url(raw: string): string {
    assert(raw.length <= LINK_LENGTH_MAX)

    if (raw.startsWith('<')) return escapes_resolve(raw.slice(1, -1))

    const url = escapes_resolve(raw)

    assert(url.length <= raw.length)

    return url
}

function escape_scan(text: string, index: number): Scan {
    assert(text.charAt(index) === '\\')

    const next = text.charAt(index + 1)

    if (next === '\n') return scan_literal('\n', index + '\\\n'.length)
    if (next.length === 0) return scan_literal('\\', index + 1)
    if (PUNCTUATION_ASCII.includes(next)) return scan_literal(next, index + '\\'.length + 1)

    return scan_literal('\\', index + 1)
}

function escapes_resolve(text: string): string {
    assert(text.length <= MARKDOWN_LENGTH_MAX)

    let resolved = ''
    let index = 0

    for (let step = 0; step < text.length; step += 1) {
        if (index >= text.length) break

        const scanned = escape_or_character(text, index)

        resolved += scanned.literal
        index = scanned.next
    }

    assert(resolved.length <= text.length)

    return resolved
}

function escape_or_character(text: string, index: number): Scan {
    assert(index < text.length)

    const character = text.charAt(index)

    if (character === '\\') return escape_scan(text, index)

    return scan_literal(character, index + 1)
}

function flanking_of(neighbors: Neighbors): Flanking {
    assert(!neighbors.after.is_space || !neighbors.after.is_punctuation)
    assert(!neighbors.before.is_space || !neighbors.before.is_punctuation)

    const { after, before } = neighbors

    return {
        is_after_punctuation: after.is_punctuation,
        is_after_space: after.is_space,
        is_before_punctuation: before.is_punctuation,
        is_before_space: before.is_space,
        is_left: is_flanking({ far: before, near: after }),
        is_right: is_flanking({ far: after, near: before }),
    }
}

function href_check(url: string): string | undefined {
    assert(url.length <= LINK_LENGTH_MAX)

    if (!URL.canParse(url)) return undefined

    const parsed = new URL(url)

    if (!SCHEMES.includes(parsed.protocol)) return undefined

    assert(parsed.href.length > 0)

    return parsed.href
}

function image_scan(text: string, index: number): Scan {
    assert(text.charAt(index) === '!')

    if (text.charAt(index + 1) !== '[') return scan_literal('!', index + 1)

    const link = link_scan(text, index + 1)

    if (link.token === undefined) return scan_literal('!', index + 1)

    assert(link.next > index)

    return link
}

function is_code_close(text: string, run: Run): boolean {
    assert(run.length > 0)
    assert(run.index < text.length)

    if (run.index === -1) return true

    return run_length(text, run.index) === run.length
}

function is_delimiter(text: string): text is Delimiter {
    assert(text.length <= 1)

    return DELIMITERS.includes(text)
}

function is_flanking(sides: SidePair): boolean {
    assert(!sides.near.is_space || !sides.near.is_punctuation)
    assert(!sides.far.is_space || !sides.far.is_punctuation)

    if (sides.near.is_space) return false
    if (!sides.near.is_punctuation) return true

    return sides.far.is_space || sides.far.is_punctuation
}

function is_parenthesis_unbalanced(url: string): boolean {
    assert(url.endsWith(')'))

    const opened = url.replaceAll(/[^\(]/gv, '').length
    const closed = url.replaceAll(/[^\)]/gv, '').length

    assert(closed >= 1)

    return closed > opened
}

function is_span_joinable(
    last: MarkdownSpan | undefined,
    span: MarkdownSpan,
): last is MarkdownSpan {
    assert(last === undefined || last.text.length > 0)
    assert(span.text.length > 0)

    if (last === undefined) return false
    if (last.kind !== 'text') return false
    if (span.kind !== 'text') return false
    if (last.is_emphasis !== span.is_emphasis) return false

    return last.is_strike === span.is_strike
}

function is_url_start(text: string, index: number): boolean {
    assert(index < text.length)

    const is_prefixed = URL_PREFIXES.some((prefix) => text.startsWith(prefix, index))

    if (!is_prefixed) return false
    if (index === 0) return true

    const before = text.charAt(index - 1)

    return URL_PRECEDERS.includes(before) || PATTERN_WHITESPACE.test(before)
}

function is_url_stop(character: string): boolean {
    assert(character.length === 1)

    if (character === '<') return true

    return PATTERN_WHITESPACE.test(character)
}

function link_label(label: string, destination: Destination): string {
    assert(label.length <= LINK_LENGTH_MAX)
    assert(destination.url.length > 0)

    if (label.trim().length === 0) return destination.url

    return label
}

function link_scan(text: string, index: number): Scan {
    assert(text.charAt(index) === '[')

    const close = bracket_close(text, index)

    if (close === -1) return scan_literal('[', index + 1)
    if (text.charAt(close + 1) !== '(') return scan_literal('[', index + 1)

    const destination = destination_scan(text, close + ']('.length)

    if (destination === undefined) return scan_literal('[', index + 1)

    const href = href_check(destination.url)

    if (href === undefined) return scan_literal('[', index + 1)

    const label = escapes_resolve(text.slice(index + 1, close))
    const token = token_link({ href, text: link_label(label, destination) })

    assert(destination.next > close)

    return { literal: '', next: destination.next, token }
}

function marks_resolve(tokens: readonly Token[]): Marks {
    assert(tokens.length <= MARKDOWN_LENGTH_MAX)

    const pairs = pairs_match(tokens)
    const consumed = tokens.map(() => false)
    const emphasis = tokens.map(() => false)
    const strike = tokens.map(() => false)

    for (let index = 0; index < pairs.length; index += 1) {
        const pair = pairs[index]

        assert(pair !== undefined)

        consumed[pair.opener] = true
        consumed[pair.closer] = true

        for (let between = pair.opener + 1; between < pair.closer; between += 1) {
            if (pair.is_strike) {
                strike[between] = true
            } else {
                emphasis[between] = true
            }
        }
    }

    assert(consumed.length === tokens.length)

    return { consumed, emphasis, strike }
}

function opener_find(tokens: readonly Token[], openers: readonly number[], closer: Token): number {
    assert(openers.length <= tokens.length)
    assert(closer.kind === 'delimiter')
    assert(closer.can_close)

    let found = -1

    for (let position = openers.length - 1; position >= 0; position -= 1) {
        const opener = token_at(tokens, openers[position] ?? -1)

        if (opener.delimiter === closer.delimiter) {
            found = position

            break
        }
    }

    assert(found < openers.length)

    return found
}

function pairs_match(tokens: readonly Token[]): readonly Pair[] {
    assert(tokens.length <= MARKDOWN_LENGTH_MAX)

    const openers: number[] = []
    const pairs: Pair[] = []

    for (let index = 0; index < tokens.length; index += 1) {
        const token = token_at(tokens, index)
        let position = -1

        if (token.can_close) position = opener_find(tokens, openers, token)

        if (position === -1) {
            if (token.can_open) openers.push(index)
        } else {
            const opener = openers[position] ?? -1

            pairs.push({ closer: index, is_strike: token.delimiter === '~', opener })
            openers.length = position
        }
    }

    assert(pairs.every((pair) => pair.opener >= 0))

    return pairs
}

function code_close(text: string, fence: Run): number {
    assert(fence.length > 0)
    assert(fence.index <= text.length)

    const marker = '`'.repeat(fence.length)
    let position = text.indexOf(marker, fence.index)

    for (let step = 0; step < text.length; step += 1) {
        if (is_code_close(text, { index: position, length: fence.length })) break

        position = text.indexOf(marker, position + run_length(text, position))
    }

    assert(position === -1 || position >= fence.index)

    return position
}

function scan_literal(literal: string, next: number): Scan {
    assert(literal.length > 0)
    assert(next > 0)

    return { literal, next, token: undefined }
}

function side_of(character: string): Side {
    assert(character.length <= 1)

    const is_space = character.length === 0 || PATTERN_WHITESPACE.test(character)

    return { is_punctuation: PATTERN_PUNCTUATION.test(character), is_space }
}

function space_skip(text: string, index: number): number {
    assert(index <= text.length)

    let position = index

    for (let step = index; step < text.length; step += 1) {
        if (!PATTERN_WHITESPACE.test(text.charAt(step))) break

        position = step + 1
    }

    assert(position >= index)

    return position
}

function span_append(last: MarkdownSpan, text: string): MarkdownSpan {
    assert(last.kind === 'text')
    assert(text.length > 0)

    return { ...last, text: `${last.text}${text}` }
}

function span_kind(kind: TokenKind): MarkdownSpanKind {
    assert(kind.length > 0)

    if (kind === 'delimiter') return 'text'

    return kind
}

function span_of(token: Token, marks: Marks, index: number): MarkdownSpan | undefined {
    assert(token.kind !== 'link' || token.href !== undefined)
    assert(index < marks.consumed.length)

    if (marks.consumed[index] === true) return undefined
    if (token.text.length === 0) return undefined

    const span: MarkdownSpan = {
        href: token.href,
        is_emphasis: marks.emphasis[index] === true,
        is_strike: marks.strike[index] === true,
        kind: span_kind(token.kind),
        text: token.text,
    }

    assert(span.kind !== 'link' || span.href !== undefined)

    return span
}

function spans_build(tokens: readonly Token[], marks: Marks): MarkdownSpan[] {
    assert(marks.consumed.length === tokens.length)

    const spans: MarkdownSpan[] = []

    for (let index = 0; index < tokens.length; index += 1) {
        const span = span_of(token_at(tokens, index), marks, index)

        if (span !== undefined) {
            const last = spans.at(-1)

            if (is_span_joinable(last, span)) {
                spans[spans.length - 1] = span_append(last, span.text)
            } else {
                spans.push(span)
            }
        }
    }

    assert(spans.length <= tokens.length)

    return spans
}

function title_skip(text: string, index: number): number {
    assert(index <= text.length)

    const quote = text.charAt(index)

    if (quote !== '"') {
        if (quote !== '\'') return index
    }

    const close = text.indexOf(quote, index + 1)

    if (close === -1) return -1

    assert(close > index)

    return close + 1
}

function token_at(tokens: readonly Token[], index: number): Token {
    assert(index >= 0)
    assert(index < tokens.length, `token ${String(index)} is past the end of the text`)

    const token = tokens[index]

    assert(token !== undefined, `token ${String(index)} is past the end of the text`)

    return token
}

function token_code(text: string): Token {
    assert(!text.includes('\n'))

    return {
        can_close: false,
        can_open: false,
        delimiter: undefined,
        href: undefined,
        kind: 'code',
        text,
    }
}

function token_delimiter(run: string, flanking: Flanking): Token {
    assert(run.length > 0)
    assert(!flanking.is_left || !flanking.is_after_space)
    assert(!flanking.is_right || !flanking.is_before_space)

    const delimiter = run.charAt(0)

    assert(is_delimiter(delimiter))
    assert(run === delimiter.repeat(run.length))

    let can_open = flanking.is_left
    let can_close = flanking.is_right

    if (delimiter === '_') {
        can_open = flanking.is_left && (!flanking.is_right || flanking.is_before_punctuation)
        can_close = flanking.is_right && (!flanking.is_left || flanking.is_after_punctuation)
    }

    return {
        can_close,
        can_open,
        delimiter,
        href: undefined,
        kind: 'delimiter',
        text: run,
    }
}

function token_link(link: LinkParts): Token {
    assert(link.text.length > 0)
    assert(link.href.length > 0)

    return {
        can_close: false,
        can_open: false,
        delimiter: undefined,
        href: link.href,
        kind: 'link',
        text: link.text,
    }
}

function token_scan(text: string, index: number): Scan {
    assert(index < text.length)

    const character = text.charAt(index)

    if (is_delimiter(character)) return delimiter_scan(text, index)

    switch (character) {
        case '!': {
            return image_scan(text, index)
        }

        case '<': {
            return autolink_scan(text, index)
        }

        case '[': {
            return link_scan(text, index)
        }

        case '\\': {
            return escape_scan(text, index)
        }

        case '`': {
            return code_scan(text, index)
        }

        case 'h': {
            return url_scan(text, index)
        }

        default: {
            return scan_literal(character, index + 1)
        }
    }
}

function token_text(text: string): Token {
    assert(text.length > 0)

    return {
        can_close: false,
        can_open: false,
        delimiter: undefined,
        href: undefined,
        kind: 'text',
        text,
    }
}

function tokens_scan(text: string): Token[] {
    assert(text.length <= MARKDOWN_LENGTH_MAX)

    const tokens: Token[] = []
    let plain = ''
    let index = 0

    for (let step = 0; step < text.length; step += 1) {
        if (index >= text.length) break

        const scanned = token_scan(text, index)

        assert(scanned.next > index)

        if (scanned.token === undefined) {
            plain += scanned.literal
        } else {
            if (plain.length > 0) tokens.push(token_text(plain))

            plain = ''
            tokens.push(scanned.token)
        }

        index = scanned.next
    }

    if (plain.length > 0) tokens.push(token_text(plain))

    assert(tokens.length <= text.length)

    return tokens
}

function url_end(text: string, index: number): number {
    assert(index < text.length)

    const limit = Math.min(text.length, index + LINK_LENGTH_MAX)
    let end = limit

    for (let position = index; position < limit; position += 1) {
        if (is_url_stop(text.charAt(position))) {
            end = position

            break
        }
    }

    const trimmed = url_trim(text.slice(index, end))

    assert(trimmed <= end - index)

    return index + trimmed
}

function url_scan(text: string, index: number): Scan {
    assert(text.charAt(index) === 'h')

    if (!is_url_start(text, index)) return scan_literal('h', index + 1)

    const end = url_end(text, index)
    const href = href_check(text.slice(index, end))

    if (href === undefined) return scan_literal('h', index + 1)

    assert(end > index)

    return { literal: '', next: end, token: token_link({ href, text: text.slice(index, end) }) }
}

function url_trim(url: string): number {
    assert(url.length <= LINK_LENGTH_MAX)

    let end = url.length

    for (let step = 0; step < url.length; step += 1) {
        const trimmed = url_trim_step(url.slice(0, end))

        if (trimmed === end) break

        end = trimmed
    }

    assert(end <= url.length)

    return end
}

function url_trim_step(url: string): number {
    assert(url.length <= LINK_LENGTH_MAX)

    const last = url.at(-1) ?? ''

    if (last.length === 0) return 0
    if (URL_TRAILERS.includes(last)) return url.length - 1
    if (last !== ')') return url.length
    if (!is_parenthesis_unbalanced(url)) return url.length

    return url.length - 1
}
