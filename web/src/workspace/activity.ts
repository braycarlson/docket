import { priority_parse, PRIORITY_TITLES, status_parse, STATUS_TITLES } from '../domain/issue'
import { COMMENT_COUNT_PER_ISSUE_MAX, EVENT_COUNT_MAX } from '../domain/limits'
import { assert } from '../lib/assert'
import type { Comment, IssueEvent, IssueEventKind } from '../domain/issue'
import type { IssueDetail } from '../tracker/tracker'


export type ActivityEntry =
    | {
        readonly comment: Comment
        readonly id: string
        readonly kind: 'comment'
    }
    | {
        readonly event: IssueEvent
        readonly id: string
        readonly kind: 'event'
    }

type ActivityText = (event: IssueEvent) => string

interface Phrase {
    readonly subject: string
    readonly value: string
}


const ACTIVITY_TEXTS: Readonly<Record<IssueEventKind, ActivityText>> = Object.freeze({
    blocked_by: text_blockers,
    comment: text_comment,
    created: text_created,
    description: text_description,
    estimate: text_estimate,
    labels: text_labels,
    parent: text_parent,
    priority: text_priority,
    status: text_status,
    title: text_title,
})


export function activity_entries(detail: IssueDetail | undefined): readonly ActivityEntry[] {
    assert(detail === undefined || detail.events.length <= EVENT_COUNT_MAX)

    if (detail === undefined) return []

    assert(detail.comments.length <= COMMENT_COUNT_PER_ISSUE_MAX)

    const events = detail.events
        .filter((event) => event.kind !== 'comment')
        .map((event) => ({ event, id: `event:${String(event.sequence)}`, kind: 'event' } as const))

    const comments = detail.comments.map((comment) => ({
        comment,
        id: `comment:${String(comment.sequence)}`,
        kind: 'comment',
    } as const))

    return [...events, ...comments].toSorted(activity_compare)
}

export function activity_text(event: IssueEvent): string {
    assert(event.actor.length > 0)
    assert(event.kind.length > 0)

    const text = ACTIVITY_TEXTS[event.kind](event)

    assert(text.length > 0)

    return text
}

function activity_compare(left: ActivityEntry, right: ActivityEntry): number {
    assert(left.id !== right.id)
    assert(left.kind.length > 0)

    return activity_time(left) - activity_time(right)
}

function activity_time(entry: ActivityEntry): number {
    assert(entry.id.length > 0)
    assert(entry.kind.length > 0)

    if (entry.kind === 'comment') return entry.comment.created_ms

    return entry.event.at_ms
}

function phrase_set(phrase: Phrase): string {
    assert(phrase.subject.length > 0)
    assert(!phrase.value.startsWith(' '))

    if (phrase.value.length === 0) return `cleared ${phrase.subject}`

    return `set ${phrase.subject} to ${phrase.value}`
}

function text_blockers(event: IssueEvent): string {
    assert(event.kind === 'blocked_by')
    assert(event.actor.length > 0)

    return phrase_set({ subject: 'blockers', value: event.value_new })
}

function text_comment(event: IssueEvent): string {
    assert(event.kind === 'comment')
    assert(event.actor.length > 0)

    return 'commented'
}

function text_created(event: IssueEvent): string {
    assert(event.kind === 'created')
    assert(event.actor.length > 0)

    return 'created the issue'
}

function text_description(event: IssueEvent): string {
    assert(event.kind === 'description')
    assert(event.actor.length > 0)

    return 'edited the description'
}

function text_estimate(event: IssueEvent): string {
    assert(event.kind === 'estimate')
    assert(event.actor.length > 0)

    return phrase_set({ subject: 'the estimate', value: event.value_new })
}

function text_labels(event: IssueEvent): string {
    assert(event.kind === 'labels')
    assert(event.actor.length > 0)

    return phrase_set({ subject: 'labels', value: event.value_new })
}

function text_parent(event: IssueEvent): string {
    assert(event.kind === 'parent')
    assert(event.actor.length > 0)

    return phrase_set({ subject: 'the parent', value: event.value_new })
}

function text_priority(event: IssueEvent): string {
    assert(event.kind === 'priority')
    assert(event.value_new.length > 0)

    const priority = priority_parse(event.value_new)

    if (priority === undefined) return `set priority to ${event.value_new}`

    return `set priority to ${PRIORITY_TITLES[priority]}`
}

function text_status(event: IssueEvent): string {
    assert(event.kind === 'status')
    assert(event.value_new.length > 0)

    const status_old = status_parse(event.value_old)
    const status_new = status_parse(event.value_new)

    assert(status_old !== undefined, `status ${event.value_old} is not a status`)
    assert(status_new !== undefined, `status ${event.value_new} is not a status`)

    return `moved from ${STATUS_TITLES[status_old]} to ${STATUS_TITLES[status_new]}`
}

function text_title(event: IssueEvent): string {
    assert(event.kind === 'title')
    assert(event.value_new.length > 0)

    return `renamed the issue to ${event.value_new}`
}
