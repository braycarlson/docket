import { assert } from '../lib/assert'
import type { PickerKind } from './workspace_state'


export type KeyAction = 'close' | 'create' | 'filter' | 'help' | 'palette' | 'toggle'

export type KeyCommand =
    | {
        readonly action: KeyAction
        readonly kind: 'action'
    }
    | {
        readonly index: number
        readonly kind: 'project'
    }
    | {
        readonly kind: 'picker'
        readonly picker: PickerKind
    }
    | {
        readonly kind: 'step'
        readonly step: number
    }

export interface KeyInput {
    readonly is_alternate: boolean
    readonly is_control: boolean
    readonly is_typing: boolean
    readonly key: string
}


const KEY_LENGTH_MAX = 32

const KEY_COMMANDS: Readonly<Record<string, KeyCommand>> = Object.freeze({
    '/': { action: 'filter', kind: 'action' },
    '?': { action: 'help', kind: 'action' },
    'ArrowDown': { kind: 'step', step: 1 },
    'ArrowUp': { kind: 'step', step: -1 },
    'b': { kind: 'picker', picker: 'blockers' },
    'c': { action: 'create', kind: 'action' },
    'e': { kind: 'picker', picker: 'estimate' },
    'Enter': { action: 'toggle', kind: 'action' },
    'Escape': { action: 'close', kind: 'action' },
    'j': { kind: 'step', step: 1 },
    'k': { kind: 'step', step: -1 },
    'l': { kind: 'picker', picker: 'labels' },
    'p': { kind: 'picker', picker: 'priority' },
    'r': { kind: 'picker', picker: 'parent' },
    's': { kind: 'picker', picker: 'status' },
})

const PATTERN_DIGIT = /^\d$/v


export function key_command(input: KeyInput): KeyCommand | undefined {
    assert(input.key.length > 0)
    assert(input.key.length <= KEY_LENGTH_MAX)

    if (input.is_control) return key_command_control(input.key)
    if (input.is_alternate) return undefined
    if (input.is_typing) return undefined
    if (PATTERN_DIGIT.test(input.key)) return { index: Number(input.key), kind: 'project' }
    if (!Object.hasOwn(KEY_COMMANDS, input.key)) return undefined

    return KEY_COMMANDS[input.key]
}

function key_command_control(key: string): KeyCommand | undefined {
    assert(key.length > 0)
    assert(key.length <= KEY_LENGTH_MAX)

    if (key.toLowerCase() === 'k') return { action: 'palette', kind: 'action' }

    return undefined
}
