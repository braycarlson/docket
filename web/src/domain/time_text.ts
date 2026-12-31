import { assert } from '../lib/assert'


export interface TimeSpan {
    readonly moment_ms: number
    readonly now_ms: number
}


const DAYS_PER_WEEK = 7
const HOURS_PER_DAY = 24
const LOCALE = 'en-US'
const MINUTES_PER_HOUR = 60
const MINUTE_MS = 60_000
const HOUR_MS = MINUTE_MS * MINUTES_PER_HOUR
const DAY_MS = HOUR_MS * HOURS_PER_DAY
const WEEK_MS = DAY_MS * DAYS_PER_WEEK

const FORMAT_DATE = Object.freeze(new Intl.DateTimeFormat(LOCALE, {
    day: 'numeric',
    month: 'short',
}))

const FORMAT_DATE_TIME = Object.freeze(new Intl.DateTimeFormat(LOCALE, {
    day: 'numeric',
    hour: 'numeric',
    hour12: true,
    minute: '2-digit',
    month: 'short',
    year: 'numeric',
}))

const FORMAT_DATE_YEAR = Object.freeze(new Intl.DateTimeFormat(LOCALE, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
}))

const FORMAT_YEAR = Object.freeze(new Intl.DateTimeFormat(LOCALE, {
    year: 'numeric',
}))


export function time_long(moment_ms: number): string {
    assert(Number.isSafeInteger(moment_ms))
    assert(moment_ms >= 0)

    return FORMAT_DATE_TIME.format(moment_ms)
}

export function time_relative(span: TimeSpan): string {
    assert(Number.isSafeInteger(span.moment_ms))
    assert(Number.isSafeInteger(span.now_ms))

    const elapsed_ms = Math.max(0, span.now_ms - span.moment_ms)

    if (elapsed_ms < MINUTE_MS) return 'just now'
    if (elapsed_ms < HOUR_MS) return `${String(Math.floor(elapsed_ms / MINUTE_MS))}m ago`
    if (elapsed_ms < DAY_MS) return `${String(Math.floor(elapsed_ms / HOUR_MS))}h ago`
    if (elapsed_ms < WEEK_MS) return `${String(Math.floor(elapsed_ms / DAY_MS))}d ago`

    return time_short(span)
}

export function time_short(span: TimeSpan): string {
    assert(Number.isSafeInteger(span.moment_ms))
    assert(Number.isSafeInteger(span.now_ms))

    if (FORMAT_YEAR.format(span.moment_ms) === FORMAT_YEAR.format(span.now_ms)) {
        return FORMAT_DATE.format(span.moment_ms)
    }

    return FORMAT_DATE_YEAR.format(span.moment_ms)
}
