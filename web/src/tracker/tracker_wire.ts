import {
    is_actor,
    issue_event_kind_parse,
    label_hue_parse,
    priority_parse,
    status_parse,
} from '../domain/issue'
import { is_issue_key, is_project_key } from '../domain/issue_key'
import {
    COMMENT_COUNT_PER_ISSUE_MAX,
    EVENT_COUNT_MAX,
    INPUT_LENGTH_MAX,
    ISSUE_BLOCKER_COUNT_MAX,
    ISSUE_COUNT_MAX,
    ISSUE_LABEL_COUNT_MAX,
    LABEL_COUNT_MAX,
    PROJECT_COUNT_MAX,
} from '../domain/limits'
import { is_label_name, TEXT_UNITS_MAX } from '../domain/text_rules'
import { assert, fail } from '../lib/assert'
import { problem, result_failure, result_success } from './tracker_rules'
import type {
    Actor,
    Comment,
    Issue,
    IssueEvent,
    IssueEventKind,
    IssueKey,
    Label,
    LabelHue,
    LabelName,
    Priority,
    Project,
    ProjectKey,
    Status,
} from '../domain/issue'
import type {
    IssueChange,
    IssueDetail,
    IssueDraft,
    ProblemField,
    Snapshot,
    TrackerChange,
    TrackerProblem,
    TrackerResult,
} from './tracker'


export type WireOperation =
    | {
        readonly body: string
        readonly issue: IssueKey
        readonly kind: 'comment_add'
    }
    | {
        readonly change: IssueChange
        readonly issue: IssueKey
        readonly kind: 'issue_change'
    }
    | {
        readonly draft: IssueDraft
        readonly kind: 'issue_create'
    }
    | {
        readonly issue: IssueKey
        readonly kind: 'issue_delete'
    }
    | {
        readonly key: string
        readonly kind: 'project_create' | 'project_rename'
        readonly name: string
    }
    | {
        readonly key: string
        readonly kind: 'project_delete'
    }
    | {
        readonly kind: 'label_create' | 'label_delete'
        readonly name: string
    }

type WireObject = Readonly<Partial<Record<string, unknown>>>


const COMMENT_MEMBERS = Object.freeze(['actor', 'body', 'created_ms', 'issue', 'sequence'])
const DETAIL_MEMBERS = Object.freeze(['comments', 'events', 'issue'])
const FAILURE_MEMBERS = Object.freeze(['ok', 'problem'])
const LABEL_MEMBERS = Object.freeze(['hue', 'name'])
const MEMBER_COUNT_MAX = 16
const PROBLEM_MEMBERS = Object.freeze(['field', 'message'])
const PROJECT_MEMBERS = Object.freeze(['created_ms', 'key', 'name'])
const REFUSAL_MEMBERS = Object.freeze(['error'])
const SNAPSHOT_MEMBERS = Object.freeze(['issues', 'labels', 'projects', 'sequence'])
const SUCCESS_MEMBERS = Object.freeze(['ok', 'value'])

const EVENT_MEMBERS = Object.freeze([
    'actor',
    'at_ms',
    'issue',
    'kind',
    'sequence',
    'value_new',
    'value_old',
])

const ISSUE_MEMBERS = Object.freeze([
    'blocked_by',
    'closed_ms',
    'created_ms',
    'description',
    'estimate_minutes',
    'key',
    'labels',
    'number',
    'parent',
    'priority',
    'project',
    'status',
    'title',
    'updated_ms',
])

const PROBLEM_FIELDS: Readonly<Record<ProblemField, true>> = Object.freeze({
    blocked_by: true,
    comment: true,
    description: true,
    estimate: true,
    issue: true,
    label: true,
    labels: true,
    parent: true,
    project: true,
    project_key: true,
    project_name: true,
    title: true,
})


export function change_decode(value: unknown): TrackerChange {
    assert(value !== undefined, 'a change is missing')
    const record = object_read(value, 'a change')
    const sequence = integer_read(record, 'sequence')
    const { kind } = record

    assert(sequence > 0, 'a change carries a sequence of zero')

    switch (kind) {
        case 'comment_added': {
            members_check(record, ['comment', 'kind', 'sequence'], kind)

            return { comment: comment_decode(record['comment']), kind, sequence }
        }

        case 'issue_deleted': {
            members_check(record, ['key', 'kind', 'sequence'], kind)

            return { key: issue_key_decode(record['key']), kind, sequence }
        }

        case 'issue_saved': {
            members_check(record, ['issue', 'kind', 'sequence'], kind)

            return { issue: issue_decode(record['issue']), kind, sequence }
        }

        case 'label_deleted': {
            members_check(record, ['kind', 'name', 'sequence'], kind)

            return { kind, name: label_name_decode(record['name']), sequence }
        }

        case 'label_saved': {
            members_check(record, ['kind', 'label', 'sequence'], kind)

            return { kind, label: label_decode(record['label']), sequence }
        }

        case 'project_deleted': {
            members_check(record, ['key', 'kind', 'sequence'], kind)

            return { key: project_key_decode(record['key']), kind, sequence }
        }

        case 'project_saved': {
            members_check(record, ['kind', 'project', 'sequence'], kind)

            return { kind, project: project_decode(record['project']), sequence }
        }

        default: {
            return fail(`a change has the unknown kind ${JSON.stringify(kind)}`)
        }
    }
}

export function comment_decode(value: unknown): Comment {
    assert(value !== undefined, 'a comment is missing')
    const record = object_read(value, 'a comment')

    members_check(record, COMMENT_MEMBERS, 'a comment')

    const comment: Comment = {
        actor: actor_decode(record['actor']),
        body: string_read(record, 'body'),
        created_ms: integer_read(record, 'created_ms'),
        issue: issue_key_decode(record['issue']),
        sequence: integer_read(record, 'sequence'),
    }

    assert(comment.sequence > 0)

    return comment
}

export function detail_decode(value: unknown): IssueDetail {
    assert(value !== undefined, 'an issue detail is missing')
    const record = object_read(value, 'an issue detail')

    members_check(record, DETAIL_MEMBERS, 'an issue detail')

    const comments = array_read(record, 'comments', COMMENT_COUNT_PER_ISSUE_MAX)
    const events = array_read(record, 'events', EVENT_COUNT_MAX)
    const issue = issue_decode(record['issue'])

    const detail: IssueDetail = {
        comments: comments.map((item) => comment_decode(item)),
        events: events.map((item) => event_decode(item)),
        issue,
    }

    assert(detail.comments.every((comment) => comment.issue === issue.key))
    assert(detail.events.every((event) => event.issue === issue.key))

    return detail
}

export function event_decode(value: unknown): IssueEvent {
    assert(value !== undefined, 'an event is missing')
    const record = object_read(value, 'an event')

    members_check(record, EVENT_MEMBERS, 'an event')

    const event: IssueEvent = {
        actor: actor_decode(record['actor']),
        at_ms: integer_read(record, 'at_ms'),
        issue: issue_key_decode(record['issue']),
        kind: event_kind_decode(record['kind']),
        sequence: integer_read(record, 'sequence'),
        value_new: string_read(record, 'value_new'),
        value_old: string_read(record, 'value_old'),
    }

    assert(event.sequence > 0)

    return event
}

export function issue_decode(value: unknown): Issue {
    assert(value !== undefined, 'an issue is missing')
    const record = object_read(value, 'an issue')

    members_check(record, ISSUE_MEMBERS, 'an issue')

    const blocked_by = array_read(record, 'blocked_by', ISSUE_BLOCKER_COUNT_MAX)
    const labels = array_read(record, 'labels', ISSUE_LABEL_COUNT_MAX)

    const issue: Issue = {
        blocked_by: blocked_by.map((item) => issue_key_decode(item)),
        closed_ms: integer_optional_read(record, 'closed_ms'),
        created_ms: integer_read(record, 'created_ms'),
        description: string_read(record, 'description'),
        estimate_minutes: integer_optional_read(record, 'estimate_minutes'),
        key: issue_key_decode(record['key']),
        labels: labels.map((item) => label_name_decode(item)),
        number: integer_read(record, 'number'),
        parent: issue_key_optional_decode(record['parent']),
        priority: priority_decode(record['priority']),
        project: project_key_decode(record['project']),
        status: status_decode(record['status']),
        title: string_read(record, 'title'),
        updated_ms: integer_read(record, 'updated_ms'),
    }

    assert(issue.number > 0)
    assert(issue.key.startsWith(`${issue.project}-`))

    return issue
}

export function issue_key_decode(value: unknown): IssueKey {
    assert(value !== undefined, 'an issue key is missing')
    assert(typeof value === 'string', 'an issue key is not text')
    assert(value.length <= INPUT_LENGTH_MAX, 'an issue key is too long')
    assert(is_issue_key(value), `${value} is not an issue key`)

    return value
}

export function label_decode(value: unknown): Label {
    assert(value !== undefined, 'a label is missing')
    const record = object_read(value, 'a label')

    members_check(record, LABEL_MEMBERS, 'a label')

    const label: Label = {
        hue: hue_decode(record['hue']),
        name: label_name_decode(record['name']),
    }

    assert(label.name.length > 0)

    return label
}

export function label_name_decode(value: unknown): LabelName {
    assert(value !== undefined, 'a label name is missing')
    assert(typeof value === 'string', 'a label name is not text')
    assert(value.length <= INPUT_LENGTH_MAX, 'a label name is too long')
    assert(is_label_name(value), `${value} is not a label name`)

    return value
}

export function problem_decode(value: unknown): TrackerProblem {
    assert(value !== undefined, 'a problem is missing')
    const record = object_read(value, 'a problem')

    members_check(record, PROBLEM_MEMBERS, 'a problem')

    const { field } = record
    const message = string_read(record, 'message')

    assert(typeof field === 'string', 'a problem names no field')
    assert(is_problem_field(field), `${field} is not a problem field`)

    return problem(field, message)
}

export function project_decode(value: unknown): Project {
    assert(value !== undefined, 'a project is missing')
    const record = object_read(value, 'a project')

    members_check(record, PROJECT_MEMBERS, 'a project')

    const project: Project = {
        created_ms: integer_read(record, 'created_ms'),
        key: project_key_decode(record['key']),
        name: string_read(record, 'name'),
    }

    assert(project.name.length > 0)

    return project
}

export function refusal_decode(value: unknown): string | undefined {
    assert(REFUSAL_MEMBERS.length === 1)
    assert(value !== undefined)

    if (!is_wire_object(value)) return undefined
    if (Object.keys(value).length !== REFUSAL_MEMBERS.length) return undefined

    const { error } = value

    if (typeof error !== 'string') return undefined

    return string_decode(error)
}

export function result_decode<Value>(
    value: unknown,
    decode: (member: unknown) => Value,
): TrackerResult<Value> {
    assert(value !== undefined, 'a result is missing')

    const record = object_read(value, 'a result')
    const { ok } = record

    assert(typeof ok === 'boolean', 'a result carries no ok member')

    if (ok) {
        members_check(record, SUCCESS_MEMBERS, 'a success')

        return result_success(decode(record['value']))
    }

    members_check(record, FAILURE_MEMBERS, 'a failure')

    return result_failure(problem_decode(record['problem']))
}

export function snapshot_decode(value: unknown): Snapshot {
    assert(value !== undefined, 'a snapshot is missing')
    const record = object_read(value, 'a snapshot')

    members_check(record, SNAPSHOT_MEMBERS, 'a snapshot')

    const issues = array_read(record, 'issues', ISSUE_COUNT_MAX)
    const labels = array_read(record, 'labels', LABEL_COUNT_MAX)
    const projects = array_read(record, 'projects', PROJECT_COUNT_MAX)

    const snapshot: Snapshot = {
        issues: issues.map((item) => issue_decode(item)),
        labels: labels.map((item) => label_decode(item)),
        projects: projects.map((item) => project_decode(item)),
        sequence: integer_read(record, 'sequence'),
    }

    assert(snapshot.issues.length === issues.length)
    assert(snapshot.projects.length <= PROJECT_COUNT_MAX)

    return snapshot
}

export function string_decode(value: unknown): string {
    assert(value !== undefined, 'a text value is missing')
    assert(typeof value === 'string', 'a value is not text')
    assert(value.length <= TEXT_UNITS_MAX, 'a text value is too long')

    return value
}

function actor_decode(value: unknown): Actor {
    assert(value !== undefined, 'an actor is missing')
    assert(typeof value === 'string', 'an actor is not text')
    assert(value.length <= INPUT_LENGTH_MAX, 'an actor is too long')
    assert(is_actor(value), `${value} is not an actor`)

    return value
}

function array_read(record: WireObject, member: string, length_max: number): readonly unknown[] {
    assert(Object.hasOwn(record, member), `the ${member} member is missing`)
    assert(Number.isSafeInteger(length_max))

    const value = record[member]

    assert(is_array(value), `${member} is not a list`)
    assert(value.length <= length_max, `${member} holds more than ${String(length_max)} items`)

    return value
}

function event_kind_decode(value: unknown): IssueEventKind {
    assert(value !== undefined, 'an event kind is missing')
    assert(typeof value === 'string', 'an event kind is not text')
    assert(value.length <= INPUT_LENGTH_MAX, 'an event kind is too long')

    const kind = issue_event_kind_parse(value)

    assert(kind !== undefined, `${value} is not an event kind`)

    return kind
}

function hue_decode(value: unknown): LabelHue {
    assert(value !== undefined, 'a label hue is missing')
    assert(typeof value === 'string', 'a label hue is not text')
    assert(value.length <= INPUT_LENGTH_MAX, 'a label hue is too long')

    const hue = label_hue_parse(value)

    assert(hue !== undefined, `${value} is not a label hue`)

    return hue
}

function integer_optional_read(record: WireObject, member: string): number | undefined {
    assert(member.length > 0)
    assert(Object.hasOwn(record, member), `the ${member} member is missing`)

    if (record[member] === null) return undefined

    return integer_read(record, member)
}

function integer_read(record: WireObject, member: string): number {
    assert(Object.hasOwn(record, member), `the ${member} member is missing`)

    const value = record[member]

    assert(typeof value === 'number', `${member} is not a number`)
    assert(Number.isSafeInteger(value), `${member} is not a whole number`)
    assert(value >= 0, `${member} is negative`)

    return value
}

function is_array(value: unknown): value is readonly unknown[] {
    assert(value !== undefined, 'a list is missing')

    return Array.isArray(value)
}

function is_problem_field(text: string): text is ProblemField {
    assert(text.length > 0)
    assert(Object.keys(PROBLEM_FIELDS).length > 0)

    return Object.hasOwn(PROBLEM_FIELDS, text)
}

function is_wire_object(value: unknown): value is WireObject {
    assert(value !== undefined, 'an object is missing')

    if (typeof value !== 'object') return false
    if (value === null) return false

    return !Array.isArray(value)
}

function issue_key_optional_decode(value: unknown): IssueKey | undefined {
    assert(value !== undefined, 'an optional issue key is missing')

    if (value === null) return undefined

    return issue_key_decode(value)
}

function members_check(record: WireObject, members: readonly string[], context: string): void {
    assert(context.length > 0)
    assert(Object.keys(record).length <= MEMBER_COUNT_MAX, `${context} has too many members`)
    assert(members.length > 0)
    assert(members.length <= MEMBER_COUNT_MAX)

    const names = Object.keys(record)
    const expected = members.join(', ')

    assert(names.length === members.length, `${context} has ${names.join(', ')}, not ${expected}`)
    assert(members.every((member) => Object.hasOwn(record, member)), `${context} lacks ${expected}`)
}

function object_read(value: unknown, context: string): WireObject {
    assert(context.length > 0)
    assert(is_wire_object(value), `${context} is not an object`)

    return value
}

function priority_decode(value: unknown): Priority {
    assert(value !== undefined, 'a priority is missing')
    assert(typeof value === 'string', 'a priority is not text')
    assert(value.length <= INPUT_LENGTH_MAX, 'a priority is too long')

    const priority = priority_parse(value)

    assert(priority !== undefined, `${value} is not a priority`)

    return priority
}

export function project_key_decode(value: unknown): ProjectKey {
    assert(value !== undefined, 'a project key is missing')
    assert(typeof value === 'string', 'a project key is not text')
    assert(value.length <= INPUT_LENGTH_MAX, 'a project key is too long')
    assert(is_project_key(value), `${value} is not a project key`)

    return value
}

function status_decode(value: unknown): Status {
    assert(value !== undefined, 'a status is missing')
    assert(typeof value === 'string', 'a status is not text')
    assert(value.length <= INPUT_LENGTH_MAX, 'a status is too long')

    const status = status_parse(value)

    assert(status !== undefined, `${value} is not a status`)

    return status
}

function string_read(record: WireObject, member: string): string {
    assert(member.length > 0)
    assert(Object.hasOwn(record, member), `the ${member} member is missing`)

    return string_decode(record[member])
}
