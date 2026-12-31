import { estimate_format } from '../domain/estimate'
import { is_status_closed } from '../domain/issue'
import { TEXT_UNITS_MAX } from '../domain/text_rules'
import { assert, unreachable } from '../lib/assert'
import type { Issue, IssueEventKind, IssueKey, Status } from '../domain/issue'
import type { IssueChange } from './tracker'


export interface EventValues {
    readonly value_new: string
    readonly value_old: string
}


const CHANGE_KINDS: Readonly<Record<IssueChange['field'], IssueEventKind>> = Object.freeze({
    blocked_by: 'blocked_by',
    description: 'description',
    estimate_minutes: 'estimate',
    labels: 'labels',
    parent: 'parent',
    priority: 'priority',
    status: 'status',
    title: 'title',
})

const LIST_SEPARATOR = ', '
const LIST_SEPARATOR_KEY = ','


export function change_apply(issue: Issue, change: IssueChange, at_ms: number): Issue {
    assert(at_ms >= issue.updated_ms)
    assert(Number.isSafeInteger(at_ms))

    switch (change.field) {
        case 'blocked_by': {
            return { ...issue, blocked_by: [...change.value], updated_ms: at_ms }
        }

        case 'description': {
            return { ...issue, description: change.value, updated_ms: at_ms }
        }

        case 'estimate_minutes': {
            return { ...issue, estimate_minutes: change.value, updated_ms: at_ms }
        }

        case 'labels': {
            return { ...issue, labels: [...change.value], updated_ms: at_ms }
        }

        case 'parent': {
            return { ...issue, parent: change.value, updated_ms: at_ms }
        }

        case 'priority': {
            return { ...issue, priority: change.value, updated_ms: at_ms }
        }

        case 'status': {
            return status_apply(issue, change.value, at_ms)
        }

        case 'title': {
            return { ...issue, title: change.value, updated_ms: at_ms }
        }

        default: {
            return unreachable(change)
        }
    }
}

export function change_kind(change: IssueChange): IssueEventKind {
    assert(change.field.length > 0)

    const kind = CHANGE_KINDS[change.field]

    assert(kind.length > 0)

    return kind
}

export function change_values(issue: Issue, change: IssueChange): EventValues {
    assert(issue.key.length > 0)
    assert(!is_change_equal(issue, change))

    const values: EventValues = {
        value_new: change_text(change),
        value_old: issue_field_text(issue, change),
    }

    assert(values.value_new.length <= TEXT_UNITS_MAX)

    return values
}

export function is_change_equal(issue: Issue, change: IssueChange): boolean {
    assert(issue.key.length > 0)
    assert(change.field.length > 0)

    switch (change.field) {
        case 'blocked_by': {
            return list_key(issue.blocked_by) === list_key(change.value)
        }

        case 'description': {
            return issue.description === change.value
        }

        case 'estimate_minutes': {
            return issue.estimate_minutes === change.value
        }

        case 'labels': {
            return list_key(issue.labels) === list_key(change.value)
        }

        case 'parent': {
            return issue.parent === change.value
        }

        case 'priority': {
            return issue.priority === change.value
        }

        case 'status': {
            return issue.status === change.value
        }

        case 'title': {
            return issue.title === change.value
        }

        default: {
            return unreachable(change)
        }
    }
}

function change_text(change: IssueChange): string {
    assert(change.field.length > 0)

    switch (change.field) {
        case 'blocked_by': {
            return change.value.join(LIST_SEPARATOR)
        }

        case 'description': {
            return ''
        }

        case 'estimate_minutes': {
            return estimate_text(change.value)
        }

        case 'labels': {
            return change.value.join(LIST_SEPARATOR)
        }

        case 'parent': {
            return key_text(change.value)
        }

        case 'priority': {
            return change.value
        }

        case 'status': {
            return change.value
        }

        case 'title': {
            return change.value
        }

        default: {
            return unreachable(change)
        }
    }
}

function estimate_text(minutes: number | undefined): string {
    assert(minutes === undefined || Number.isSafeInteger(minutes))

    if (minutes === undefined) return ''

    assert(minutes > 0)

    return estimate_format(minutes)
}

function list_key(items: readonly string[]): string {
    assert(items.every((item) => item.length > 0))
    assert(items.every((item) => !item.includes(LIST_SEPARATOR_KEY)))

    return items.join(LIST_SEPARATOR_KEY)
}

function issue_field_text(issue: Issue, change: IssueChange): string {
    assert(issue.key.length > 0)
    assert(change.field.length > 0)

    switch (change.field) {
        case 'blocked_by': {
            return issue.blocked_by.join(LIST_SEPARATOR)
        }

        case 'description': {
            return ''
        }

        case 'estimate_minutes': {
            return estimate_text(issue.estimate_minutes)
        }

        case 'labels': {
            return issue.labels.join(LIST_SEPARATOR)
        }

        case 'parent': {
            return key_text(issue.parent)
        }

        case 'priority': {
            return issue.priority
        }

        case 'status': {
            return issue.status
        }

        case 'title': {
            return issue.title
        }

        default: {
            return unreachable(change)
        }
    }
}

function key_text(key: IssueKey | undefined): string {
    assert(key === undefined || key.length > 0)

    if (key === undefined) return ''

    assert(key.includes('-'))

    return key
}

function status_apply(issue: Issue, status: Status, at_ms: number): Issue {
    assert(at_ms >= issue.updated_ms)
    assert(status !== issue.status)

    const is_closed_before = is_status_closed(issue.status)
    const is_closed_after = is_status_closed(status)

    if (is_closed_after === is_closed_before) return { ...issue, status, updated_ms: at_ms }
    if (is_closed_after) return { ...issue, closed_ms: at_ms, status, updated_ms: at_ms }

    return { ...issue, closed_ms: undefined, status, updated_ms: at_ms }
}
