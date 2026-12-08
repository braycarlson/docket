import { describe, expect, test } from 'vitest'

import { assert } from '../lib/assert'


interface Property {
    readonly name: string
    readonly pattern: Readonly<RegExp>
}

interface Range {
    readonly first: number
    readonly last: number
}


const POINT_MAX = 0x10_FF_FF
const POINT_SURROGATE_FIRST = 0xD8_00
const POINT_SURROGATE_LAST = 0xDF_FF
const RANGE_COUNT_MAX = 4096

const PROPERTIES: readonly Property[] = Object.freeze([
    { name: 'letters', pattern: /^\p{L}$/v },
    { name: 'numbers', pattern: /^\p{N}$/v },
    { name: 'pictographs', pattern: /^\p{Extended_Pictographic}$/v },
    { name: 'spaces', pattern: /^\s$/v },
])

const RANGE_TYPE = 'pub const Range = struct {\n    first: u21,\n    last: u21,\n};\n'


describe('unicode tables', () => {
    test('src/unicode.zig holds the ranges this JavaScript engine matches', async () => {
        const text = zig_render(PROPERTIES)

        expect(text.endsWith('};\n')).toBe(true)

        await expect(text).toMatchFileSnapshot('../../../src/unicode.zig')
    })

    test('the ranges are sorted, disjoint, and separated by a gap', () => {
        for (let index = 0; index < PROPERTIES.length; index += 1) {
            const property = PROPERTIES[index]

            assert(property !== undefined)

            const ranges = ranges_of(property.pattern)

            expect(ranges.length).toBeGreaterThan(0)
            expect(is_ascending(ranges)).toBe(true)
        }
    })
})


function is_ascending(ranges: readonly Range[]): boolean {
    assert(ranges.length > 0)
    assert(ranges.length <= RANGE_COUNT_MAX)

    for (let index = 0; index < ranges.length; index += 1) {
        const range = ranges[index]

        assert(range !== undefined)

        if (range.first > range.last) return false

        const next = ranges[index + 1]

        if (next !== undefined) {
            if (next.first <= range.last + 1) return false
        }
    }

    return true
}

function is_point_member(pattern: Readonly<RegExp>, point: number): boolean {
    assert(pattern.flags.includes('v'))
    assert(point >= 0)
    assert(point <= POINT_MAX)

    if (point < POINT_SURROGATE_FIRST) return pattern.test(String.fromCodePoint(point))
    if (point > POINT_SURROGATE_LAST) return pattern.test(String.fromCodePoint(point))

    return false
}

function range_render(range: Range): string {
    assert(range.first <= range.last)
    assert(range.last <= POINT_MAX)

    const first = range.first.toString(16)
    const last = range.last.toString(16)

    return `    .{ .first = 0x${first}, .last = 0x${last} },\n`
}

function ranges_of(pattern: Readonly<RegExp>): Range[] {
    assert(pattern.flags.includes('v'))
    assert(pattern.source.startsWith('^'))

    const ranges: Range[] = []
    let first = -1

    for (let point = 0; point <= POINT_MAX; point += 1) {
        if (is_point_member(pattern, point)) {
            if (first === -1) first = point
        } else {
            if (first !== -1) ranges.push({ first, last: point - 1 })

            first = -1
        }
    }

    if (first !== -1) ranges.push({ first, last: POINT_MAX })

    assert(ranges.length <= RANGE_COUNT_MAX)

    return ranges
}

function table_render(property: Property): string {
    assert(property.name.length > 0)
    assert(property.pattern.flags.includes('v'))

    const ranges = ranges_of(property.pattern)
    const lines: string[] = [`pub const ${property.name} = [_]Range{\n`]

    for (let index = 0; index < ranges.length; index += 1) {
        const range = ranges[index]

        assert(range !== undefined)

        lines.push(range_render(range))
    }

    lines.push('};\n')

    return lines.join('')
}

function zig_render(properties: readonly Property[]): string {
    assert(properties.length > 0)
    assert(properties.length <= RANGE_COUNT_MAX)

    const blocks: string[] = [RANGE_TYPE]

    for (let index = 0; index < properties.length; index += 1) {
        const property = properties[index]

        assert(property !== undefined)

        blocks.push(table_render(property))
    }

    return blocks.join('\n')
}
