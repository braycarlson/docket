import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { assert } from '../lib/assert'
import {
    panel_width_clamp,
    panel_width_format,
    panel_width_key,
    PANEL_WIDTH_MAX,
    panel_width_parse,
    PANEL_WIDTH_STEP,
    PANEL_WIDTH_TEXT_LENGTH_MAX,
} from './panel_width'
import type { PanelBounds } from './panel_width'


const BOUNDS_SPAN_MAX = 4000
const BOUND_MIN_MAX = 2000
const WIDTH_EXTREME = 1_000_000

const TEXTS_FOREIGN: readonly string[] = Object.freeze([
    '',
    ' 440',
    '440 ',
    '0440',
    '44.0',
    '4e2',
    '0x1b',
    '+440',
    '-440',
    '0',
    '-0',
    'NaN',
    'wide',
])

const KEYS_IGNORED: readonly string[] = Object.freeze([
    'ArrowDown',
    'ArrowUp',
    'Enter',
    'Escape',
    'PageDown',
    'PageUp',
    'Tab',
    'j',
])

const bounds_arbitrary = fc
    .tuple(
        fc.integer({ max: BOUND_MIN_MAX, min: 1 }),
        fc.integer({ max: BOUNDS_SPAN_MAX, min: 0 }),
        fc.double({ max: 1, min: 0, noNaN: true }),
    )
    .map(([min, span, position]): PanelBounds => ({
        max: min + span,
        min,
        now: min + Math.round(span * position),
    }))


describe('stored panel widths', () => {
    test('parse inverts format for every storable width', () => {
        fc.assert(fc.property(fc.integer({ max: PANEL_WIDTH_MAX, min: 1 }), (width) => {
            expect(panel_width_parse(panel_width_format(width))).toBe(width)
        }))

        expect(panel_width_format(440)).toBe('440')
        expect(panel_width_parse('440')).toBe(440)
    })

    test('parse accepts only text that format writes', () => {
        const text_arbitrary = fc.string({ maxLength: PANEL_WIDTH_TEXT_LENGTH_MAX })

        fc.assert(fc.property(text_arbitrary, (text) => {
            expect(text.length).toBeLessThanOrEqual(PANEL_WIDTH_TEXT_LENGTH_MAX)

            const width = panel_width_parse(text)

            if (width !== undefined) expect(panel_width_format(width)).toBe(text)
        }))

        for (let index = 0; index < TEXTS_FOREIGN.length; index += 1) {
            const text = TEXTS_FOREIGN[index]

            assert(text !== undefined)

            expect(panel_width_parse(text)).toBeUndefined()
        }
    })

    test('the widest width fits the text bound the loader enforces', () => {
        expect(panel_width_format(PANEL_WIDTH_MAX)).toHaveLength(PANEL_WIDTH_TEXT_LENGTH_MAX)
        expect(panel_width_parse(panel_width_format(PANEL_WIDTH_MAX))).toBe(PANEL_WIDTH_MAX)
    })
})

describe('panel width bounds', () => {
    test('clamp lands inside the bounds and keeps a width already inside', () => {
        const width_arbitrary = fc.double({ max: WIDTH_EXTREME, min: -WIDTH_EXTREME, noNaN: true })

        fc.assert(fc.property(bounds_arbitrary, width_arbitrary, (bounds, width) => {
            const clamped = panel_width_clamp(width, bounds)

            expect(clamped).toBeGreaterThanOrEqual(bounds.min)
            expect(clamped).toBeLessThanOrEqual(bounds.max)
            expect(panel_width_clamp(clamped, bounds)).toBe(clamped)
            expect(panel_width_clamp(bounds.now, bounds)).toBe(bounds.now)
        }))
    })

    test('Home and End reach the bounds and the arrows move the edge within them', () => {
        fc.assert(fc.property(bounds_arbitrary, (bounds) => {
            expect(bounds.min).toBeLessThanOrEqual(bounds.max)

            const wider = panel_width_key('ArrowLeft', bounds)
            const narrower = panel_width_key('ArrowRight', bounds)

            expect(panel_width_key('Home', bounds)).toBe(bounds.min)
            expect(panel_width_key('End', bounds)).toBe(bounds.max)
            expect(wider).toBeGreaterThanOrEqual(bounds.now)
            expect(wider).toBeLessThanOrEqual(bounds.max)
            expect(narrower).toBeLessThanOrEqual(bounds.now)
            expect(narrower).toBeGreaterThanOrEqual(bounds.min)
        }))

        expect(panel_width_key('Home', { max: 900, min: 320, now: 440 })).toBe(320)
    })

    test('an arrow away from a bound is undone by the opposite arrow', () => {
        fc.assert(fc.property(bounds_arbitrary, (bounds) => {
            expect(bounds.now).toBeGreaterThanOrEqual(bounds.min)

            fc.pre(bounds.now + PANEL_WIDTH_STEP <= bounds.max)

            const wider = panel_width_key('ArrowLeft', bounds)

            assert(wider !== undefined)

            expect(wider).toBeGreaterThan(bounds.now)
            expect(panel_width_key('ArrowRight', { ...bounds, now: wider })).toBe(bounds.now)
        }))
    })

    test('keys other than the arrows, Home, and End leave the width alone', () => {
        const bounds: PanelBounds = { max: 900, min: 320, now: 440 }

        for (let index = 0; index < KEYS_IGNORED.length; index += 1) {
            const key = KEYS_IGNORED[index]

            assert(key !== undefined)

            expect(panel_width_key(key, bounds)).toBeUndefined()
        }

        expect(KEYS_IGNORED.length).toBeGreaterThan(0)
    })
})
