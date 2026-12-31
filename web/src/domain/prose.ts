import { assert } from '../lib/assert'
import { fence_open, is_blank_line, is_fence_close } from './markdown'
import { code_span_end, run_length } from './markdown_inline'
import type { Fence } from './markdown'


interface ProseState {
    readonly fence: Fence | undefined
    readonly kept: readonly string[]
    readonly paragraph: readonly string[]
}

interface SpanEnd {
    readonly is_code: boolean
    readonly stop: number
}


const FENCE_CHARACTERS = ' `~'


export function prose_of(text: string): string {
    assert(Number.isSafeInteger(text.length))

    const lines = text.split('\n')
    let state: ProseState = { fence: undefined, kept: [], paragraph: [] }

    for (let index = 0; index < lines.length; index += 1) {
        state = prose_step(state, lines[index] ?? '')
    }

    const kept = [...state.kept, ...paragraph_blank(state.paragraph)]

    assert(kept.length === lines.length)

    return kept.join('\n')
}

function code_blank(text: string): string {
    assert(text.startsWith('`'))
    assert(text.length > 1)

    return text.replaceAll(/[^\n]/gv, ' ')
}

function fence_after(line: string, fence: Fence): Fence | undefined {
    assert(!line.includes('\n'))
    assert(fence.length > 0)

    if (is_fence_close(line, fence)) return undefined

    return fence
}

function fence_blank(line: string): string {
    assert(!line.includes('\n'))

    if (fence_open(line) === undefined) return line

    const blanked = line.slice(fence_characters_end(line)).padStart(line.length)

    assert(blanked.length === line.length)
    assert(fence_open(blanked) === undefined)

    return blanked
}

function fence_characters_end(line: string): number {
    assert(line.length > 0)
    assert(!line.includes('\n'))

    let end = 0

    for (let index = 0; index < line.length; index += 1) {
        if (!FENCE_CHARACTERS.includes(line.charAt(index))) break

        end = index + 1
    }

    assert(end > 0)

    return end
}

function paragraph_blank(paragraph: readonly string[]): readonly string[] {
    assert(paragraph.every((line) => !is_blank_line(line)))

    if (paragraph.length === 0) return []

    const blanked = spans_blank(paragraph.join('\n')).split('\n')

    assert(blanked.length === paragraph.length)

    return blanked.map((line) => fence_blank(line))
}

function prose_step(state: ProseState, line: string): ProseState {
    assert(!line.includes('\n'))
    assert(state.fence === undefined || state.paragraph.length === 0)

    if (state.fence !== undefined) {
        return { fence: fence_after(line, state.fence), kept: [...state.kept, ''], paragraph: [] }
    }

    const fence = fence_open(line)
    const finished = [...state.kept, ...paragraph_blank(state.paragraph)]

    if (fence !== undefined) return { fence, kept: [...finished, ''], paragraph: [] }
    if (is_blank_line(line)) return { fence, kept: [...finished, line], paragraph: [] }

    return { ...state, paragraph: [...state.paragraph, line] }
}

function spans_blank(text: string): string {
    assert(text.length > 0)

    let blanked = ''
    let position = 0

    for (let step = 0; step < text.length; step += 1) {
        const tick = text.indexOf('`', position)

        if (tick === -1) break

        const end = span_end(text, tick)

        blanked += text.slice(position, tick)
        blanked += span_text(text.slice(tick, end.stop), end.is_code)
        position = end.stop
    }

    blanked += text.slice(position)

    assert(blanked.length === text.length)

    return blanked
}

function span_end(text: string, tick: number): SpanEnd {
    assert(text.charAt(tick) === '`')

    const end = code_span_end(text, tick)

    if (end !== -1) return { is_code: true, stop: end }

    const stop = tick + run_length(text, tick)

    assert(stop > tick)

    return { is_code: false, stop }
}

function span_text(text: string, is_code: boolean): string {
    assert(text.startsWith('`'))
    assert(typeof is_code === 'boolean')

    if (is_code) return code_blank(text)

    return text
}
