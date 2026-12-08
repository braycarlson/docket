import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import {
    estimate_format,
    estimate_parse,
    ESTIMATE_PRESETS_MINUTES,
    is_estimate_valid,
} from './estimate'
import { ESTIMATE_MINUTES_MAX, ESTIMATE_MINUTES_STEP } from './limits'


const STEP_COUNT_MAX = ESTIMATE_MINUTES_MAX / ESTIMATE_MINUTES_STEP


describe('estimates', () => {
    test('parse inverts format for every valid estimate', () => {
        fc.assert(fc.property(fc.integer({ max: STEP_COUNT_MAX, min: 1 }), (count) => {
            expect(count).toBeGreaterThanOrEqual(1)

            const minutes = count * ESTIMATE_MINUTES_STEP

            expect(is_estimate_valid(minutes)).toBe(true)
            expect(estimate_parse(estimate_format(minutes))).toBe(minutes)
        }))
    })

    test('format writes minutes under an hour and hours from an hour up', () => {
        expect(estimate_format(15)).toBe('15m')
        expect(estimate_format(60)).toBe('1h')
        expect(estimate_format(90)).toBe('1.5h')
        expect(estimate_format(75)).toBe('1.25h')
    })

    test('parse rejects values off the quarter-hour grid', () => {
        expect(estimate_parse('1.1')).toBeUndefined()
        expect(estimate_parse('10m')).toBeUndefined()
        expect(estimate_parse('0')).toBeUndefined()
        expect(estimate_parse('1001h')).toBeUndefined()
    })

    test('presets double from a quarter hour', () => {
        expect(ESTIMATE_PRESETS_MINUTES[0]).toBe(ESTIMATE_MINUTES_STEP)
        expect(ESTIMATE_PRESETS_MINUTES.every((minutes) => is_estimate_valid(minutes))).toBe(true)
    })
})
