import { assert } from '../lib/assert'
import { ESTIMATE_MINUTES_MAX, ESTIMATE_MINUTES_STEP, INPUT_LENGTH_MAX } from './limits'


const ESTIMATE_PATTERN = /^(?<amount>\d{1,5}(?:\.\d{1,2})?)\s?(?<unit>[hm]?)$/v
const HOUR_DIGITS_FRACTION_MAX = 2
const MINUTES_PER_HOUR = 60
const PRESET_COUNT = 8
const PRESET_GROWTH = 2
const UNITS: readonly string[] = Object.freeze(['', 'h', 'm'])

export const ESTIMATE_PRESETS_MINUTES: readonly number[] = Object.freeze(estimate_presets())


export function estimate_format(minutes: number): string {
    assert(is_estimate_valid(minutes))
    assert(MINUTES_PER_HOUR % ESTIMATE_MINUTES_STEP === 0)

    if (minutes < MINUTES_PER_HOUR) return `${String(minutes)}m`

    const hours = Number((minutes / MINUTES_PER_HOUR).toFixed(HOUR_DIGITS_FRACTION_MAX))

    assert(hours >= 1)

    return `${String(hours)}h`
}

export function estimate_parse(text: string): number | undefined {
    assert(text.length <= INPUT_LENGTH_MAX)
    assert(ESTIMATE_PATTERN.flags.includes('v'))

    const match = ESTIMATE_PATTERN.exec(text.trim().toLowerCase())
    const amount = match?.groups?.['amount']

    if (amount === undefined) return undefined

    const unit = match?.groups?.['unit']

    if (unit === undefined) return undefined

    const minutes = Number(amount) * estimate_unit_minutes(unit)

    if (!is_estimate_valid(minutes)) return undefined

    assert(minutes <= ESTIMATE_MINUTES_MAX)

    return minutes
}

export function is_estimate_valid(minutes: number): boolean {
    assert(!Number.isNaN(minutes))
    assert(ESTIMATE_MINUTES_MAX % ESTIMATE_MINUTES_STEP === 0)

    if (!Number.isSafeInteger(minutes)) return false
    if (minutes < ESTIMATE_MINUTES_STEP) return false
    if (minutes > ESTIMATE_MINUTES_MAX) return false

    return minutes % ESTIMATE_MINUTES_STEP === 0
}

function estimate_presets(): number[] {
    const presets: number[] = []

    for (let index = 0; index < PRESET_COUNT; index += 1) {
        presets.push(ESTIMATE_MINUTES_STEP * (PRESET_GROWTH ** index))
    }

    assert(presets.length === PRESET_COUNT)
    assert(presets.every((minutes) => is_estimate_valid(minutes)))

    return presets
}

function estimate_unit_minutes(unit: string): number {
    assert(unit.length <= 1)
    assert(UNITS.includes(unit))

    if (unit === 'm') return 1

    return MINUTES_PER_HOUR
}
