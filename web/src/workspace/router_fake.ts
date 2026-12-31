import { is_project_key } from '../domain/issue_key'
import { assert } from '../lib/assert'
import type { Route, Router } from './router'


const ENTRY_COUNT_MAX = 64


export class RouterFake implements Router {
    readonly #entries: Route[]
    #index = 0

    public constructor(route: Route) {
        assert(route.project === undefined || is_project_key(route.project))

        this.#entries = [route]

        assert(this.route() === route)
    }

    public back(): boolean {
        assert(this.#index < this.#entries.length)
        assert(this.#entries.length <= ENTRY_COUNT_MAX)

        if (this.#index === 0) return false

        this.#index -= 1

        return true
    }

    public entries(): readonly Route[] {
        assert(this.#index < this.#entries.length)
        assert(this.#entries.length <= ENTRY_COUNT_MAX)

        return [...this.#entries]
    }

    public forward(): boolean {
        assert(this.#index < this.#entries.length)
        assert(this.#entries.length <= ENTRY_COUNT_MAX)

        if (this.#index + 1 === this.#entries.length) return false

        this.#index += 1

        return true
    }

    public push(route: Route): undefined {
        assert(route.project === undefined || is_project_key(route.project))
        assert(this.#entries.length < ENTRY_COUNT_MAX)

        const { label, project } = this.route()
        const is_current = route.label === label && route.project === project

        if (is_current) return undefined

        this.#entries.length = this.#index + 1
        this.#entries.push(route)
        this.#index += 1

        return undefined
    }

    public replace(route: Route): undefined {
        assert(route.project === undefined || is_project_key(route.project))
        assert(this.#index < this.#entries.length)

        this.#entries[this.#index] = route

        return undefined
    }

    public route(): Route {
        const route = this.#entries[this.#index]

        assert(route !== undefined)
        assert(this.#entries.length <= ENTRY_COUNT_MAX)

        return route
    }
}
