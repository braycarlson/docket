import { LISTENER_COUNT_MAX } from '../domain/limits'
import { assert } from '../lib/assert'
import type { ListenerID, TrackerChange, TrackerListener } from './tracker'


export class Listeners {
    readonly #slots: (TrackerListener | undefined)[]

    public constructor() {
        this.#slots = Array.from<TrackerListener | undefined>({ length: LISTENER_COUNT_MAX })

        assert(this.#slots.length === LISTENER_COUNT_MAX)
        assert(this.#slots.every((slot) => slot === undefined))
    }

    public add(listener: TrackerListener): ListenerID {
        assert(this.#slots.length === LISTENER_COUNT_MAX)
        assert(!this.#slots.includes(listener))

        const id = this.#slots.indexOf(undefined)

        assert(is_listener_id(id), `more than ${String(LISTENER_COUNT_MAX)} listeners`)

        this.#slots[id] = listener

        return id
    }

    public changed(change: TrackerChange): void {
        assert(change.sequence > 0)
        assert(this.#slots.length === LISTENER_COUNT_MAX)

        for (let index = 0; index < this.#slots.length; index += 1) {
            this.#slots[index]?.tracker_changed(structuredClone(change))
        }
    }

    public count(): number {
        assert(this.#slots.length === LISTENER_COUNT_MAX)

        const count = this.#slots.filter((slot) => slot !== undefined).length

        assert(count <= LISTENER_COUNT_MAX)

        return count
    }

    public remove(id: ListenerID): void {
        assert(is_listener_id(id))
        assert(this.#slots[id] !== undefined)

        this.#slots[id] = undefined
    }

    public reset(): void {
        assert(this.#slots.length === LISTENER_COUNT_MAX)
        assert(this.#slots.some((slot) => slot !== undefined))

        for (let index = 0; index < this.#slots.length; index += 1) {
            this.#slots[index]?.tracker_reset()
        }
    }
}


function is_listener_id(id: number): id is ListenerID {
    assert(Number.isSafeInteger(id))
    assert(id >= -1)

    if (id < 0) return false

    return id < LISTENER_COUNT_MAX
}
