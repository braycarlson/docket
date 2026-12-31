import { assert } from '../lib/assert'
import type { Setter } from 'solid-js'


interface DialogTarget {
    readonly set: Setter<HTMLDialogElement | undefined>
}

interface PopoverTarget {
    readonly set: Setter<HTMLDivElement | undefined>
}

interface ScrollerTarget {
    readonly set: Setter<HTMLDivElement | undefined>
}

interface SeparatorTarget {
    readonly set: Setter<HTMLDivElement | undefined>
}

interface TextareaTarget {
    readonly set: Setter<HTMLTextAreaElement | undefined>
}


type DialogCallback = (element: HTMLDialogElement) => void

type PopoverCallback = (element: HTMLDivElement) => void

type ScrollerCallback = (element: HTMLDivElement) => void

type SeparatorCallback = (element: HTMLDivElement) => void

type TextareaCallback = (element: HTMLTextAreaElement) => void


export function dialog_reference(set: Setter<HTMLDialogElement | undefined>): DialogCallback {
    assert(typeof set === 'function')
    assert(set.length <= 1)

    return dialog_assign.bind(undefined, { set })
}

export function popover_reference(set: Setter<HTMLDivElement | undefined>): PopoverCallback {
    assert(typeof set === 'function')
    assert(set.length <= 1)

    return popover_assign.bind(undefined, { set })
}

export function scroller_reference(set: Setter<HTMLDivElement | undefined>): ScrollerCallback {
    assert(typeof set === 'function')
    assert(set.length <= 1)

    return scroller_assign.bind(undefined, { set })
}

export function separator_reference(set: Setter<HTMLDivElement | undefined>): SeparatorCallback {
    assert(typeof set === 'function')
    assert(set.length <= 1)

    return separator_assign.bind(undefined, { set })
}

export function textarea_reference(set: Setter<HTMLTextAreaElement | undefined>): TextareaCallback {
    assert(typeof set === 'function')
    assert(set.length <= 1)

    return textarea_assign.bind(undefined, { set })
}

function dialog_assign(target: DialogTarget, element: HTMLDialogElement): void {
    assert(element.tagName === 'DIALOG')
    assert(typeof target.set === 'function')

    target.set(element)
}

function popover_assign(target: PopoverTarget, element: HTMLDivElement): void {
    assert(element.popover === 'manual')
    assert(typeof target.set === 'function')

    target.set(element)
}

function scroller_assign(target: ScrollerTarget, element: HTMLDivElement): void {
    assert(element.tagName === 'DIV')
    assert(typeof target.set === 'function')

    target.set(element)
}

function separator_assign(target: SeparatorTarget, element: HTMLDivElement): void {
    assert(element.getAttribute('role') === 'separator')
    assert(typeof target.set === 'function')

    target.set(element)
}

function textarea_assign(target: TextareaTarget, element: HTMLTextAreaElement): void {
    assert(element.tagName === 'TEXTAREA')
    assert(typeof target.set === 'function')

    target.set(element)
}
