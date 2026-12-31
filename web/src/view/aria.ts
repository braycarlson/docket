import { assert } from '../lib/assert'


export type AriaBoolean = 'false' | 'true'


export function aria_boolean(is_true: boolean): AriaBoolean {
    assert(typeof is_true === 'boolean')

    const text = String(is_true)

    assert(is_aria_boolean(text))

    return text
}

function is_aria_boolean(text: string): text is AriaBoolean {
    assert(text.length > 0)
    assert(text === text.toLowerCase())

    return text === 'true' || text === 'false'
}
