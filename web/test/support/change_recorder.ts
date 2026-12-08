import { assert } from '../../src/lib/assert'
import type { TrackerChange, TrackerListener } from '../../src/tracker/tracker'


const CHANGE_COUNT_MAX = 100_000
const KEY_LENGTH_MAX = 64


export class ChangeRecorder implements TrackerListener {
    readonly #reset = Promise.withResolvers<number>()
    #target = 0
    #waiter: PromiseWithResolvers<number> | undefined = undefined
    public readonly changes: unknown[] = []
    public resets = 0

    #waiter_check(): void {
        assert(this.#target >= 0)
        assert(this.changes.length <= CHANGE_COUNT_MAX)

        if (this.#waiter === undefined) return
        if (this.changes.length < this.#target) return

        this.#waiter.resolve(this.changes.length)
        this.#waiter = undefined
    }

    public async reach(count: number): Promise<number> {
        assert(Number.isSafeInteger(count))
        assert(this.#waiter === undefined)

        const waiter = Promise.withResolvers<number>()

        this.#target = count
        this.#waiter = waiter
        this.#waiter_check()

        return waiter.promise
    }

    public async reset_reached(): Promise<number> {
        assert(Number.isSafeInteger(this.resets))
        assert(this.changes.length < CHANGE_COUNT_MAX)

        return this.#reset.promise
    }


    public tracker_changed(change: TrackerChange): void {
        assert(change.sequence > 0)
        assert(this.changes.length < CHANGE_COUNT_MAX)

        this.changes.push(masked(change))
        this.#waiter_check()

        assert(this.#waiter === undefined || this.changes.length < this.#target)
    }

    public tracker_reset(): void {
        assert(this.changes.length < CHANGE_COUNT_MAX)
        assert(Number.isSafeInteger(this.resets))

        this.resets += 1
        this.#reset.resolve(this.resets)
    }
}


export function masked(value: unknown): unknown {
    assert(value !== undefined)

    const text = JSON.stringify(value, mask_replace)
    const result: unknown = JSON.parse(text)

    return result
}

function mask_replace(key: string, value: unknown): unknown {
    assert(key.length <= KEY_LENGTH_MAX)
    assert(typeof value !== 'function', `${key} holds a function`)

    if (!key.endsWith('_ms')) return value
    if (typeof value !== 'number') return value

    return 0
}
