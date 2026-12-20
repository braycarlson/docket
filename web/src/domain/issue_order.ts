import { assert } from '../lib/assert'
import { is_status_closed, PRIORITY_RANKS, STATUSES } from './issue'
import { INPUT_LENGTH_MAX, ISSUE_COUNT_MAX } from './limits'
import type { Issue, IssueKey, ProjectKey, Status } from './issue'


export interface IssueGroup {
    readonly issues: readonly Issue[]
    readonly status: Status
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

    return Math.ceil((index + 1) / GROUP_PAGE_LENGTH) * GROUP_PAGE_LENGTH
}

export function is_issue_match(issue: Issue, filter: string): boolean {
    assert(filter.length <= INPUT_LENGTH_MAX)
    assert(issue.title.length > 0)

    const needle = filter.trim().toLowerCase()

    if (needle.length === 0) return true
    if (issue.key.toLowerCase().includes(needle)) return true
    if (issue.title.toLowerCase().includes(needle)) return true

    return issue.labels.some((label) => label === needle)
}

export function is_issue_visible(
    issue: Issue,
    project: ProjectKey | undefined,
    filter: string,
): boolean {
    assert(issue.key.length > 0)
    assert(filter.length <= INPUT_LENGTH_MAX)

    if (project === undefined) return is_issue_match(issue, filter)
    if (issue.project !== project) return false

    return is_issue_match(issue, filter)
}

export function issue_compare(left: Issue, right: Issue): number {
    assert(is_status_closed(left.status) === (left.closed_ms !== undefined))
    assert(is_status_closed(right.status) === (right.closed_ms !== undefined))

    const closed = (right.closed_ms ?? 0) - (left.closed_ms ?? 0)

    if (closed !== 0) return closed

    const rank = PRIORITY_RANKS[left.priority] - PRIORITY_RANKS[right.priority]

    if (rank !== 0) return rank
    if (left.updated_ms !== right.updated_ms) return right.updated_ms - left.updated_ms
    if (left.project !== right.project) return left.project.localeCompare(right.project)

    return right.number - left.number
}

export function issue_groups(
    issues: readonly Issue[],
    project: ProjectKey | undefined,
    filter: string,
): readonly IssueGroup[] {
    assert(issues.length <= ISSUE_COUNT_MAX)
    assert(filter.length <= INPUT_LENGTH_MAX)
    assert(STATUS_DISPLAY_ORDER.length === STATUSES.length)

    const matching = issues.filter((issue) => is_issue_visible(issue, project, filter))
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
