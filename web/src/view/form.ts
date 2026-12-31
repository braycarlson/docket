import { TEXT_UNITS_MAX } from '../domain/text_rules'
import { assert } from '../lib/assert'


export function form_key(form: HTMLFormElement, event: KeyboardEvent): void {
    assert(event.type === 'keydown')
    assert(form.tagName === 'FORM')

    if (event.key !== 'Enter') return

    const is_modified = event.ctrlKey || event.metaKey

    if (!is_modified) return

    event.preventDefault()
    form.requestSubmit()
}

export function form_text(data: FormData, name: string): string {
    assert(name.length > 0)
    assert(data.has(name), `the form has no field named ${name}`)

    const value = data.get(name)

    assert(typeof value === 'string', `the field ${name} holds a file`)
    assert(value.length <= TEXT_UNITS_MAX)

    return value
}
