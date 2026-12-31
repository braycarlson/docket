import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { assert } from '../lib/assert'
import { key_command } from './keyboard'
import type { KeyCommand, KeyInput } from './keyboard'


interface ShortcutCase {
    readonly command: KeyCommand
    readonly key: string
}


const DIGIT_KEYS: readonly string[] = Object.freeze([
    '0',
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
    '7',
    '8',
    '9',
])

const KEYS_NAMED = Object.freeze([
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'Backspace',
    'Delete',
    'End',
    'Enter',
    'Escape',
    'Home',
    'PageDown',
    'PageUp',
    'Shift',
    'Tab',
])

const SHORTCUTS: readonly ShortcutCase[] = Object.freeze([
    { command: { action: 'filter', kind: 'action' }, key: '/' },
    { command: { action: 'help', kind: 'action' }, key: '?' },
    { command: { action: 'create', kind: 'action' }, key: 'c' },
    { command: { action: 'toggle', kind: 'action' }, key: 'Enter' },
    { command: { action: 'close', kind: 'action' }, key: 'Escape' },
    { command: { kind: 'step', step: 1 }, key: 'j' },
    { command: { kind: 'step', step: 1 }, key: 'ArrowDown' },
    { command: { kind: 'step', step: -1 }, key: 'k' },
    { command: { kind: 'step', step: -1 }, key: 'ArrowUp' },
    { command: { kind: 'picker', picker: 'priority' }, key: 'p' },
    { command: { kind: 'picker', picker: 'status' }, key: 's' },
    { command: { kind: 'picker', picker: 'labels' }, key: 'l' },
    { command: { kind: 'picker', picker: 'estimate' }, key: 'e' },
    { command: { kind: 'picker', picker: 'parent' }, key: 'r' },
    { command: { kind: 'picker', picker: 'blockers' }, key: 'b' },
])


describe('key_command', () => {
    test('maps each documented shortcut to its command', () => {
        for (let index = 0; index < SHORTCUTS.length; index += 1) {
            const shortcut = SHORTCUTS[index]

            assert(shortcut !== undefined)

            expect(is_documented(shortcut.key)).toBe(true)
            expect(key_command(input_plain(shortcut.key))).toStrictEqual(shortcut.command)
        }

        expect(SHORTCUTS.length).toBeGreaterThan(0)
    })

    test('maps a digit to the project at that position', () => {
        for (let index = 0; index < DIGIT_KEYS.length; index += 1) {
            const digit = DIGIT_KEYS[index]

            assert(digit !== undefined)

            expect(is_documented(digit)).toBe(true)
            expect(key_command(input_plain(digit))).toStrictEqual({ index, kind: 'project' })
        }

        expect(DIGIT_KEYS).toHaveLength(10)
    })

    test('maps no other key without a modifier', () => {
        const keys = key_arbitrary().filter((key) => !is_documented(key))

        fc.assert(fc.property(keys, (key) => {
            expect(key_command(input_plain(key))).toBeUndefined()
            expect(is_documented(key)).toBe(false)
        }))
    })

    test('ignores every key while a field has focus', () => {
        fc.assert(fc.property(key_arbitrary(), fc.boolean(), (key, is_alternate) => {
            const input = { is_alternate, is_control: false, is_typing: true, key }

            expect(key_command(input)).toBeUndefined()
            expect(input.is_typing).toBe(true)
        }))
    })

    test('ignores Alt combinations', () => {
        fc.assert(fc.property(key_arbitrary(), fc.boolean(), (key, is_typing) => {
            const input = { is_alternate: true, is_control: false, is_typing, key }

            expect(key_command(input)).toBeUndefined()
            expect(input.is_alternate).toBe(true)
        }))
    })

    test('opens the palette on Ctrl K, even while typing, and maps no other Ctrl key', () => {
        const palette: KeyCommand = { action: 'palette', kind: 'action' }

        fc.assert(fc.property(key_arbitrary(), fc.boolean(), (key, is_typing) => {
            const command = key_command({ is_alternate: false, is_control: true, is_typing, key })

            expect(command).toStrictEqual(command_control_expected(key))
        }))

        expect(key_command({ is_alternate: false, is_control: true, is_typing: true, key: 'K' }))
            .toStrictEqual(palette)

        expect(key_command({ ...input_plain('c'), is_control: true })).toBeUndefined()
        expect(key_command(input_plain('k'))).not.toStrictEqual(palette)
    })
})


function command_control_expected(key: string): KeyCommand | undefined {
    assert(key.length > 0)
    assert(key.length <= 32)

    if (key === 'k') return { action: 'palette', kind: 'action' }
    if (key === 'K') return { action: 'palette', kind: 'action' }

    return undefined
}

function input_plain(key: string): KeyInput {
    assert(key.length > 0)
    assert(key.length <= 32)

    return { is_alternate: false, is_control: false, is_typing: false, key }
}

function is_documented(key: string): boolean {
    assert(key.length > 0)
    assert(key.length <= 32)
    assert(DIGIT_KEYS.length === 10)
    assert(SHORTCUTS.length > 0)

    if (DIGIT_KEYS.includes(key)) return true

    return SHORTCUTS.some((shortcut) => shortcut.key === key)
}

function key_arbitrary(): fc.Arbitrary<string> {
    assert(KEYS_NAMED.length > 0)
    assert(KEYS_NAMED.every((key) => key.length > 1))
    assert(SHORTCUTS.some((shortcut) => KEYS_NAMED.includes(shortcut.key)))
    assert(DIGIT_KEYS.length === 10)

    const character = fc.string({ maxLength: 1, minLength: 1 })

    return fc.oneof(fc.constantFrom(...KEYS_NAMED), character)
}
