import { assert } from '../lib/assert'
import { member_parse } from '../lib/member'
import { INPUT_LENGTH_MAX } from './limits'


declare const brand: unique symbol

export type Actor = string & { readonly [brand]: 'actor' }
export type IssueKey = string & { readonly [brand]: 'issue_key' }
export type LabelHue = 'blue' | 'green' | 'orange' | 'pink' | 'red' | 'teal' | 'violet' | 'yellow'
export type LabelName = string & { readonly [brand]: 'label_name' }
export type Priority = 'high' | 'low' | 'medium' | 'none' | 'urgent'
export type ProjectKey = string & { readonly [brand]: 'project_key' }
export type Status = 'backlog' | 'canceled' | 'done' | 'in_progress' | 'in_review' | 'todo'

export type IssueEventKind =
    | 'blocked_by'
    | 'comment'
    | 'created'
    | 'description'
    | 'estimate'
    | 'labels'
    | 'parent'
    | 'priority'
    | 'status'
    | 'title'

export interface Comment {
    readonly actor: Actor
    readonly body: string
    readonly created_ms: number
    readonly issue: IssueKey
    readonly sequence: number
}

export interface Issue {
    readonly blocked_by: readonly IssueKey[]
    readonly closed_ms: number | undefined
    readonly created_ms: number
    readonly description: string
    readonly estimate_minutes: number | undefined
    readonly key: IssueKey
    readonly labels: readonly LabelName[]
    readonly number: number
    readonly parent: IssueKey | undefined
    readonly priority: Priority
    readonly project: ProjectKey
    readonly status: Status
    readonly title: string
    readonly updated_ms: number
}

export interface IssueEvent {
    readonly actor: Actor
    readonly at_ms: number
    readonly issue: IssueKey
    readonly kind: IssueEventKind
    readonly sequence: number
    readonly value_new: string
    readonly value_old: string
}

export interface Label {
    readonly hue: LabelHue
    readonly name: LabelName
}

export interface Project {
    readonly created_ms: number
    readonly key: ProjectKey
    readonly name: string
}


const ACTOR_LENGTH_MAX = 32
const ACTOR_PATTERN = /^[a-z][\d\-a-z]*$/v

export const ACTOR_SELF = actor_from('you')

export const ISSUE_EVENT_KINDS: readonly IssueEventKind[] = Object.freeze([
    'blocked_by',
    'comment',
    'created',
    'description',
    'estimate',
    'labels',
    'parent',
    'priority',
    'status',
    'title',
])

export const LABEL_HUES: readonly LabelHue[] = Object.freeze([
    'blue',
    'green',
    'orange',
    'pink',
    'red',
    'teal',
    'violet',
    'yellow',
])

export const PRIORITIES: readonly Priority[] = Object.freeze([
    'urgent',
    'high',
    'medium',
    'low',
    'none',
])

export const PRIORITY_RANKS: Readonly<Record<Priority, number>> = Object.freeze({
    high: 1,
    low: 3,
    medium: 2,
    none: 4,
    urgent: 0,
})

export const PRIORITY_TITLES: Readonly<Record<Priority, string>> = Object.freeze({
    high: 'High',
    low: 'Low',
    medium: 'Medium',
    none: 'No priority',
    urgent: 'Urgent',
})

export const STATUSES: readonly Status[] = Object.freeze([
    'backlog',
    'todo',
    'in_progress',
    'in_review',
    'done',
    'canceled',
])

export const STATUS_TITLES: Readonly<Record<Status, string>> = Object.freeze({
    backlog: 'Backlog',
    canceled: 'Canceled',
    done: 'Done',
    in_progress: 'In Progress',
    in_review: 'In Review',
    todo: 'Todo',
})


export function actor_from(text: string): Actor {
    assert(text.length <= ACTOR_LENGTH_MAX)
    assert(is_actor(text), `${text} is not an actor name`)

    return text
}

export function is_actor(text: string): text is Actor {
    assert(text.length <= INPUT_LENGTH_MAX)
    assert(ACTOR_PATTERN.flags.includes('v'))

    if (text.length === 0) return false
    if (text.length > ACTOR_LENGTH_MAX) return false

    return ACTOR_PATTERN.test(text)
}

export function is_status_closed(status: Status): boolean {
    assert(STATUSES.includes(status))
    assert(STATUSES.length === Object.keys(STATUS_TITLES).length)

    return status === 'done' || status === 'canceled'
}

export function issue_event_kind_parse(text: string): IssueEventKind | undefined {
    assert(text.length <= INPUT_LENGTH_MAX)
    assert(ISSUE_EVENT_KINDS.length > 0)

    return member_parse(ISSUE_EVENT_KINDS, text)
}

export function label_hue_parse(text: string): LabelHue | undefined {
    assert(text.length <= INPUT_LENGTH_MAX)
    assert(LABEL_HUES.length > 0)

    return member_parse(LABEL_HUES, text)
}

export function priority_parse(text: string): Priority | undefined {
    assert(text.length <= INPUT_LENGTH_MAX)
    assert(PRIORITIES.length === Object.keys(PRIORITY_RANKS).length)

    return member_parse(PRIORITIES, text)
}

export function status_parse(text: string): Status | undefined {
    assert(text.length <= INPUT_LENGTH_MAX)
    assert(STATUSES.length === Object.keys(STATUS_TITLES).length)

    return member_parse(STATUSES, text)
}
