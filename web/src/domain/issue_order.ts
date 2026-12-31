import { assert } from '../lib/assert'
import { is_status_closed, PRIORITIES, PRIORITY_RANKS, STATUSES } from './issue'
import { is_issue_labeled } from './label_order'
import { INPUT_LENGTH_MAX, ISSUE_COUNT_MAX, ISSUE_NUMBER_MAX } from './limits'
import { is_query_empty, is_query_match, query_parse } from './search_query'
import type { Issue, IssueKey, LabelName, ProjectKey, Status } from './issue'
import type { SearchQuery } from './search_query'


export interface GroupReach {
    readonly shown: number
    readonly status: Status
}

export interface IssueGroup {
    readonly issues: readonly Issue[]
    readonly status: Status
}

export interface ListView {
    readonly collapsed: readonly Status[]
    readonly filter: string
    readonly label: LabelName | undefined
    readonly project: ProjectKey | undefined
}


export const GROUP_PAGE_LENGTH = 100

export const STATUS_DISPLAY_ORDER: readonly Status[] = Object.freeze([
    'in_progress',
    'in_review',
    'todo',
    'backlog',
    'done',
    'canceled',
])


export function group_reach(
    groups: readonly IssueGroup[],
    shown: Readonly<Record<Status, number>>,
    key: IssueKey,
): GroupReach | undefined {
    assert(groups.length === STATUSES.length)
    assert(Object.keys(shown).length === STATUSES.length)
    assert(key.length > 0)

    const group = groups.find((candidate) => candidate.issues.some((issue) => issue.key === key))

    if (group === undefined) return undefined

    return { shown: group_shown_reaching(group, key, shown[group.status]), status: group.status }
}

export function group_rows(group: IssueGroup, shown: number): readonly Issue[] {
    assert(group.issues.length <= ISSUE_COUNT_MAX)
    assert(Number.isSafeInteger(shown))
    assert(shown >= GROUP_PAGE_LENGTH)

    return group.issues.slice(0, shown)
}

export function group_shown_reaching(group: IssueGroup, key: IssueKey, shown: number): number {
    assert(group.issues.length <= ISSUE_COUNT_MAX)
    assert(key.length > 0)
    assert(Number.isSafeInteger(shown))
    assert(shown >= GROUP_PAGE_LENGTH)

    const index = group.issues.findIndex((issue) => issue.key === key)

    if (index < shown) return shown

    const reached = Math.ceil((index + 1) / GROUP_PAGE_LENGTH) * GROUP_PAGE_LENGTH

    assert(reached > index)

    return reached
}

export function groups_shown_initial(shown: number): Record<Status, number> {
    assert(Number.isSafeInteger(shown))
    assert(shown > 0)

    return {
        backlog: shown,
        canceled: shown,
        done: shown,
        in_progress: shown,
        in_review: shown,
        todo: shown,
    }
}

export function is_issue_listed(issue: Issue, view: ListView): boolean {
    assert(issue.key.length > 0)
    assert(view.collapsed.length <= STATUSES.length)

    if (view.collapsed.includes(issue.status)) return false
    if (!is_issue_labeled(issue, view.label)) return false

    return is_issue_visible(issue, view.project, view.filter)
}

export function is_issue_match(issue: Issue, filter: string): boolean {
    assert(filter.length <= INPUT_LENGTH_MAX)
    assert(issue.title.length > 0)

    return is_issue_found(issue, query_parse(filter))
}

export function is_issue_visible(
    issue: Issue,
    project: ProjectKey | undefined,
    filter: string,
): boolean {
    assert(issue.key.length > 0)
    assert(filter.length <= INPUT_LENGTH_MAX)

    if (!is_issue_placed(issue, project)) return false

    return is_issue_match(issue, filter)
}

export function issue_compare(left: Issue, right: Issue): number {
    assert(is_status_closed(left.status) === (left.closed_ms !== undefined))
    assert(is_status_closed(right.status) === (right.closed_ms !== undefined))

    const closed = (right.closed_ms ?? 0) - (left.closed_ms ?? 0)

    assert(Number.isSafeInteger(closed))

    if (closed !== 0) return closed

    const rank = PRIORITY_RANKS[left.priority] - PRIORITY_RANKS[right.priority]

    assert(Math.abs(rank) < PRIORITIES.length)

    if (rank !== 0) return rank

    const updated = right.updated_ms - left.updated_ms

    assert(Number.isSafeInteger(updated))

    if (updated !== 0) return updated
    if (left.project !== right.project) return left.project.localeCompare(right.project)

    const number = right.number - left.number

    assert(Math.abs(number) < ISSUE_NUMBER_MAX)

    return number
}

export function issue_find(issues: readonly Issue[], key: IssueKey | undefined): Issue | undefined {
    assert(issues.length <= ISSUE_COUNT_MAX)
    assert(key === undefined || key.length > 0)

    if (key === undefined) return undefined

    return issues.find((issue) => issue.key === key)
}

export function issue_groups(
    issues: readonly Issue[],
    project: ProjectKey | undefined,
    filter: string,
): readonly IssueGroup[] {
    assert(issues.length <= ISSUE_COUNT_MAX)
    assert(filter.length <= INPUT_LENGTH_MAX)
    assert(STATUS_DISPLAY_ORDER.length === STATUSES.length)

    const query = query_parse(filter)
    const placed = issues.filter((issue) => is_issue_placed(issue, project))
    const matching = placed.filter((issue) => is_issue_found(issue, query))
    const groups: IssueGroup[] = []

    for (let index = 0; index < STATUS_DISPLAY_ORDER.length; index += 1) {
        const status = STATUS_DISPLAY_ORDER[index]

        assert(status !== undefined)

        const members = matching.filter((issue) => issue.status === status)

        groups.push({ issues: members.toSorted(issue_compare), status })
    }

    assert(groups.length === STATUS_DISPLAY_ORDER.length)

    return groups
}

export function issue_neighbor(issues: readonly Issue[], key: IssueKey): IssueKey | undefined {
    assert(issues.length <= ISSUE_COUNT_MAX)
    assert(key.length > 0)

    const index = issues.findIndex((issue) => issue.key === key)

    if (index === -1) return undefined

    return issues[index + 1]?.key ?? issues[index - 1]?.key
}

export function issue_step_target(
    visible: readonly Issue[],
    selected: IssueKey | undefined,
    step: number,
): IssueKey | undefined {
    assert(visible.length <= ISSUE_COUNT_MAX)
    assert(step !== 0)

    if (visible.length === 0) return undefined

    const index = visible.findIndex((issue) => issue.key === selected)

    if (index === -1) return visible[0]?.key

    const target = Math.min(visible.length - 1, Math.max(0, index + step))

    return visible[target]?.key
}

export function issues_visible(
    groups: readonly IssueGroup[],
    collapsed: readonly Status[],
    shown: Readonly<Record<Status, number>>,
): readonly Issue[] {
    assert(groups.length > 0)
    assert(collapsed.length <= groups.length)
    assert(Object.keys(shown).length === groups.length)

    const open = groups.filter((group) => !collapsed.includes(group.status))

    return open.flatMap((group) => group_rows(group, shown[group.status]))
}

function is_issue_found(issue: Issue, query: SearchQuery): boolean {
    assert(issue.key.length > 0)
    assert(query.excluded.length <= INPUT_LENGTH_MAX)

    if (is_query_empty(query)) return true

    return is_query_match(query, [issue.key, issue.title, ...issue.labels], [])
}

function is_issue_placed(issue: Issue, project: ProjectKey | undefined): boolean {
    assert(issue.key.length > 0)
    assert(project === undefined || project.length > 0)

    if (project === undefined) return true

    return issue.project === project
}
