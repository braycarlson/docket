import { assert } from '../../src/lib/assert'


const RANDOM_MODULUS = 2_147_483_647
const RANDOM_MULTIPLIER = 48_271


export class Random {
    #state: number

    public constructor(seed: number) {
        assert(Number.isSafeInteger(seed))
        assert(seed > 0)

        this.#state = seed % RANDOM_MODULUS
    }

    public below(bound: number): number {
        assert(Number.isSafeInteger(bound))
        assert(bound > 0)

        this.#state = (this.#state * RANDOM_MULTIPLIER) % RANDOM_MODULUS

        const value = this.#state % bound

        assert(value < bound)

        return value
    }

    public one_in(count: number): boolean {
        assert(Number.isSafeInteger(count))
        assert(count > 1)

        return this.below(count) === 0
    }

    public pick<Item>(items: readonly Item[]): Item {
        assert(items.length > 0)
        assert(items.length < RANDOM_MODULUS)

        const item = items[this.below(items.length)]

        assert(item !== undefined)

        return item
    }
}
