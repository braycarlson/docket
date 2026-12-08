import { assert } from './assert'


export type StorageProblem = 'blocked' | 'full'


const STORAGE_TEXT_LENGTH_MAX = 256


export function storage_read(key: string, length_max: number): string | undefined {
    assert(key.length > 0)
    assert(Number.isSafeInteger(length_max))
    assert(length_max <= STORAGE_TEXT_LENGTH_MAX)

    const storage = storage_local()

    if (storage === undefined) return undefined

    const text = storage.getItem(key)

    if (text === null) return undefined
    if (text.length > length_max) return undefined

    return text
}

export function storage_write(key: string, text: string | undefined): StorageProblem | undefined {
    assert(key.length > 0)
    assert(text === undefined || text.length <= STORAGE_TEXT_LENGTH_MAX)

    const storage = storage_local()

    if (storage === undefined) return 'blocked'

    if (text === undefined) {
        storage.removeItem(key)

        return undefined
    }

    try {
        storage.setItem(key, text)
    } catch (error) {
        if (error instanceof DOMException) return 'full'

        throw error
    }

    assert(storage.getItem(key) === text)

    return undefined
}

function storage_local(): Storage | undefined {
    try {
        return globalThis.localStorage
    } catch (error) {
        if (error instanceof DOMException) return undefined

        throw error
    }
}
