import { is_project_key } from '../domain/issue_key'
import { LABEL_NAME_LENGTH_MAX, PROJECT_KEY_LENGTH_MAX } from '../domain/limits'
import { is_label_name } from '../domain/text_rules'
import { assert } from '../lib/assert'
import type { Issue, LabelName, ProjectKey } from '../domain/issue'


export interface Route {
    readonly label?: LabelName
    readonly project: ProjectKey | undefined
}

export interface Router {
    readonly push: (route: Route) => string | undefined
    readonly replace: (route: Route) => string | undefined
    readonly route: () => Route
}

type RouteWrite = 'push' | 'replace'


const PARAMETER_LABEL = 'label'
const PARAMETER_PROJECT = 'project'
const PARAMETERS: readonly string[] = Object.freeze([PARAMETER_LABEL, PARAMETER_PROJECT])
const ROUTE_WRITES: readonly RouteWrite[] = Object.freeze(['push', 'replace'])

const MESSAGE_THROTTLED =
    'The browser is throttling history updates, so the address may not match this list.'


export class RouterBrowser implements Router {
    readonly #history: History
    readonly #location: Location

    public constructor(history: History, location: Location) {
        assert(history.length > 0)
        assert(URL.canParse(location.href))

        this.#history = history
        this.#location = location
    }

    #is_current(route: Route): boolean {
        assert(route.label === undefined || is_label_name(route.label))
        assert(route.project === undefined || is_project_key(route.project))

        return route_format(route, this.#location.href) === this.#location.href
    }

    #write(kind: RouteWrite, route: Route): string | undefined {
        assert(ROUTE_WRITES.includes(kind))
        assert(route.project === undefined || is_project_key(route.project))

        if (this.#is_current(route)) return undefined

        const href = route_format(route, this.#location.href)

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

        assert(problem !== undefined || this.#is_current(route))

        return problem
    }

    public replace(route: Route): string | undefined {
        assert(route.project === undefined || is_project_key(route.project))

        const problem = this.#write('replace', route)

        assert(problem !== undefined || this.#is_current(route))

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
    assert(route.label === undefined || is_label_name(route.label))
    assert(route.project === undefined || is_project_key(route.project))

    const url = new URL(href)
    const entries = [...url.searchParams].filter(([name]) => !PARAMETERS.includes(name))
    const parameters = new URLSearchParams(entries)

    if (route.project !== undefined) parameters.append(PARAMETER_PROJECT, route.project)
    if (route.label !== undefined) parameters.append(PARAMETER_LABEL, route.label)

    url.search = parameters.toString()

    const parsed = route_parse(url.href)

    assert(parsed.label === route.label)
    assert(parsed.project === route.project)

    return url.href
}

export function route_of(project: ProjectKey | undefined, label: LabelName | undefined): Route {
    assert(project === undefined || is_project_key(project))
    assert(label === undefined || is_label_name(label))

    if (label === undefined) return { project }

    return { label, project }
}

export function route_parse(href: string): Route {
    assert(URL.canParse(href), `${href} is not an address`)

    const { searchParams: parameters } = new URL(href)
    const label = label_parse(parameters.get(PARAMETER_LABEL))
    const project = project_parse(parameters.get(PARAMETER_PROJECT))

    return route_of(project, label)
}

export function route_showing(route: Route, issue: Issue): Route {
    assert(route.project === undefined || is_project_key(route.project))
    assert(is_project_key(issue.project))

    const label = issue.labels.find((name) => name === route.label)

    if (route.project === undefined) return route_of(route.project, label)

    return route_of(issue.project, label)
}

function label_parse(text: string | null): LabelName | undefined {
    assert(text === null || Number.isSafeInteger(text.length))

    if (text === null) return undefined
    if (text.length > LABEL_NAME_LENGTH_MAX) return undefined
    if (!is_label_name(text)) return undefined

    return text
}

function project_parse(text: string | null): ProjectKey | undefined {
    assert(text === null || Number.isSafeInteger(text.length))

    if (text === null) return undefined
    if (text.length > PROJECT_KEY_LENGTH_MAX) return undefined
    if (!is_project_key(text)) return undefined

    return text
}
