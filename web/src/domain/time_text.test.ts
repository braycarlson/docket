import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { assert } from '../lib/assert'
import { time_long, time_relative, time_short } from './time_text'
import type { TimeSpan } from './time_text'


const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
const MINUTE_MS = 60_000
const MOMENT_MS_MAX = 4_102_444_800_000
const NOW_MS = 1_795_975_200_000
const SPACE_NARROW = String.fromCodePoint(0x20_2F)

const FORMAT_PARTS = Object.freeze(new Intl.DateTimeFormat('en-US', {
    day: 'numeric',
    hour: 'numeric',
    hourCycle: 'h12',
    minute: '2-digit',
    month: 'short',
    year: 'numeric',
}))


describe('time_long', () => {
    test('writes the month, day, year, and a 12-hour time', () => {
        fc.assert(fc.property(fc.integer({ max: MOMENT_MS_MAX, min: 0 }), (moment_ms) => {
            const text = time_long(moment_ms).replaceAll(SPACE_NARROW, ' ')

            expect(text).toBe(time_reference(moment_ms))
            expect(text).toMatch(/ [AP]M$/v)
        }))

        expect(time_long(NOW_MS).startsWith('Nov ')).toBe(true)
        expect(time_long(NOW_MS)).toContain(', 2026, ')
    })
})

describe('time_relative', () => {
    test('names minutes, hours, and days, then falls back to the date', () => {
        expect(time_relative(span_before(0))).toBe('just now')
        expect(time_relative(span_before(5 * MINUTE_MS))).toBe('5m ago')
        expect(time_relative(span_before(HOUR_MS))).toBe('1h ago')
        expect(time_relative(span_before(3 * HOUR_MS))).toBe('3h ago')
        expect(time_relative(span_before(DAY_MS))).toBe('1d ago')
        expect(time_relative(span_before(2 * DAY_MS))).toBe('2d ago')
        expect(time_relative(span_before(30 * DAY_MS))).toMatch(/^Oct \d+$/v)
    })
})

describe('time_short', () => {
    test('adds the year only for another year', () => {
        expect(time_short(span_before(0))).toMatch(/^Nov \d+$/v)
        expect(time_short(span_before(400 * DAY_MS))).toMatch(/, 2025$/v)
    })
})


function span_before(elapsed_ms: number): TimeSpan {
    assert(Number.isSafeInteger(elapsed_ms))
    assert(elapsed_ms >= 0)

    return { moment_ms: NOW_MS - elapsed_ms, now_ms: NOW_MS }
}

function time_part(parts: readonly Readonly<Intl.DateTimeFormatPart>[], kind: string): string {
    assert(parts.length > 0)
    assert(kind.length > 0)

    const part = parts.find((candidate) => candidate.type === kind)

    assert(part !== undefined, `the formatter wrote no ${kind}`)

    return part.value
}

function time_reference(moment_ms: number): string {
    assert(Number.isSafeInteger(moment_ms))
    assert(moment_ms >= 0)

    const parts = FORMAT_PARTS.formatToParts(moment_ms)
    const day = `${time_part(parts, 'month')} ${time_part(parts, 'day')}`
    const date = `${day}, ${time_part(parts, 'year')}`
    const clock = `${time_part(parts, 'hour')}:${time_part(parts, 'minute')}`

    return `${date}, ${clock} ${time_part(parts, 'dayPeriod')}`
}
