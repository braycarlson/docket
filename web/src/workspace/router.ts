import { is_project_key } from '../domain/issue_key'
import { PROJECT_KEY_LENGTH_MAX } from '../domain/limits'
import { assert } from '../lib/assert'
import type { ProjectKey } from '../domain/issue'


export interface Route {
    readonly project: ProjectKey | undefined
}

export interface Router {
    readonly push: (route: Route) => string | undefined
    readonly replace: (route: Route) => string | undefined
    readonly route: () => Route
}

type RouteWrite = 'push' | 'replace'


const PARAMETER_PROJECT = 'project'
const ROUTE_WRITES: readonly RouteWrite[] = Object.freeze(['push', 'replace'])

const MESSAGE_THROTTLED =
    'The browser is throttling history updates, so the address may not match this project.'


export class RouterBrowser implements Router {
    readonly #history: History
    readonly #location: Location

    public constructor(history: History, location: Location) {
        assert(history.length > 0)
        assert(URL.canParse(location.href))

        this.#history = history
        this.#location = location
    }

    #write(kind: RouteWrite, route: Route): string | undefined {
        assert(ROUTE_WRITES.includes(kind))
        assert(route.project === undefined || is_project_key(route.project))

        const href = route_format(route, this.#location.href)

        if (href === this.#location.href) return undefined

        try {
            this.#write_state(kind, href)
        } catch (error) {
            if (!(error instanceof DOMException)) throw error
            if (error.name !== 'SecurityError') throw error

            return MESSAGE_THROTTLED
        }

        if (this.#location.href !== href) return MESSAGE_THROTTLED

        return undefined
    }

    #write_state(kind: RouteWrite, href: string): void {
        assert(ROUTE_WRITES.includes(kind))
        assert(URL.canParse(href))

        if (kind === 'push') {
            this.#history.pushState(undefined, '', href)
        } else {
            this.#history.replaceState(undefined, '', href)
        }
    }

    public push(route: Route): string | undefined {
        assert(route.project === undefined || is_project_key(route.project))

        const problem = this.#write('push', route)

        assert(problem !== undefined || this.route().project === route.project)

        return problem
    }

    public replace(route: Route): string | undefined {
        assert(route.project === undefined || is_project_key(route.project))

        const problem = this.#write('replace', route)

        assert(problem !== undefined || this.route().project === route.project)

        return problem
    }

    public route(): Route {
        assert(URL.canParse(this.#location.href))

        const route = route_parse(this.#location.href)

        assert(route.project === undefined || is_project_key(route.project))

        return route
    }
}


export function route_format(route: Route, href: string): string {
    assert(URL.canParse(href), `${href} is not an address`)
    assert(route.project === undefined || is_project_key(route.project))

    const url = new URL(href)
    const entries = [...url.searchParams].filter(([name]) => name !== PARAMETER_PROJECT)
    const parameters = new URLSearchParams(entries)

    if (route.project !== undefined) parameters.append(PARAMETER_PROJECT, route.project)

    url.search = parameters.toString()

    assert(route_parse(url.href).project === route.project)

    return url.href
}

export function route_parse(href: string): Route {
    assert(URL.canParse(href), `${href} is not an address`)

    const url = new URL(href)
    const text = url.searchParams.get(PARAMETER_PROJECT)

    if (text === null) return { project: undefined }
    if (text.length > PROJECT_KEY_LENGTH_MAX) return { project: undefined }
    if (!is_project_key(text)) return { project: undefined }

    return { project: text }
}
