import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { actor_from } from '../domain/issue'
import { issue_key_from, project_key_from } from '../domain/issue_key'
import { assert } from '../lib/assert'
import { activity_entries, activity_text } from './activity'
import type { Comment, Issue, IssueEvent, IssueEventKind } from '../domain/issue'
import type { IssueDetail } from '../tracker/tracker'
import type { ActivityEntry } from './activity'


interface TextCase {
    readonly kind: IssueEventKind
    readonly text: string
    readonly value_new: string
    readonly value_old: string
}


const ACTOR = actor_from('codex')
const ENTRY_COUNT_MAX = 30
const KEY = issue_key_from('WEB-7')

const EVENT_KINDS: readonly IssueEventKind[] = Object.freeze([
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

const ISSUE: Issue = Object.freeze({
    blocked_by: [],
    closed_ms: undefined,
    created_ms: 0,
    description: '',
    estimate_minutes: undefined,
    key: KEY,
    labels: [],
    number: 7,
    parent: undefined,
    priority: 'none',
    project: project_key_from('WEB'),
    status: 'todo',
    title: 'Escape user names in notification emails',
    updated_ms: 0,
})

const TEXT_CASES: readonly TextCase[] = Object.freeze([
    {
        kind: 'blocked_by',
        text: 'set blockers to API-1, API-2',
        value_new: 'API-1, API-2',
        value_old: '',
    },
    { kind: 'blocked_by', text: 'cleared blockers', value_new: '', value_old: 'API-1' },
    { kind: 'comment', text: 'commented', value_new: '', value_old: '' },
    { kind: 'created', text: 'created the issue', value_new: '', value_old: '' },
    { kind: 'description', text: 'edited the description', value_new: '', value_old: '' },
    { kind: 'estimate', text: 'set the estimate to 1.5h', value_new: '1.5h', value_old: '' },
    { kind: 'estimate', text: 'cleared the estimate', value_new: '', value_old: '2h' },
    { kind: 'labels', text: 'set labels to bug, ux', value_new: 'bug, ux', value_old: 'bug' },
    { kind: 'labels', text: 'cleared labels', value_new: '', value_old: 'ux' },
    { kind: 'parent', text: 'set the parent to WEB-2', value_new: 'WEB-2', value_old: '' },
    { kind: 'parent', text: 'cleared the parent', value_new: '', value_old: 'WEB-2' },
    { kind: 'priority', text: 'set priority to Urgent', value_new: 'urgent', value_old: 'low' },
    { kind: 'priority', text: 'set priority to No priority', value_new: 'none', value_old: 'high' },
    {
        kind: 'status',
        text: 'moved from Todo to In Progress',
        value_new: 'in_progress',
        value_old: 'todo',
    },
    {
        kind: 'status',
        text: 'moved from In Review to Done',
        value_new: 'done',
        value_old: 'in_review',
    },
    {
        kind: 'title',
        text: 'renamed the issue to Fix the parser',
        value_new: 'Fix the parser',
        value_old: 'Parser',
    },
])


describe('activity_entries', () => {
    test('is empty before the detail loads', () => {
        expect(activity_entries(undefined)).toStrictEqual([])
        expect(activity_entries(detail_build([], []))).toStrictEqual([])
    })

    test('merges the events and comments in time order and leaves out comment events', () => {
        fc.assert(fc.property(detail_arbitrary(), (detail) => {
            const entries = activity_entries(detail)
            const events = detail.events.filter((event) => event.kind !== 'comment')

            const expected = [
                ...events.map((event) => `event:${String(event.sequence)}`),
                ...detail.comments.map((comment) => `comment:${String(comment.sequence)}`),
            ]

            const ids = entries.map((entry) => entry.id)

            expect(entries).toHaveLength(expected.length)
            expect(ids.toSorted(text_compare)).toStrictEqual(expected.toSorted(text_compare))
            expect(is_time_ordered(entries)).toBe(true)
            expect(entries.some((entry) => is_comment_event(entry))).toBe(false)
        }))
    })
})

describe('activity_text', () => {
    test('describes each change in plain words that follow the actor name', () => {
        for (let index = 0; index < TEXT_CASES.length; index += 1) {
            const text_case = TEXT_CASES[index]

            assert(text_case !== undefined)

            const event = event_build(text_case)

            expect(activity_text(event)).toBe(text_case.text)
        }

        const kinds = new Set(TEXT_CASES.map((text_case) => text_case.kind))

        expect(kinds.size).toBe(EVENT_KINDS.length)
    })

    test('starts in lower case and ends without a period', () => {
        for (let index = 0; index < TEXT_CASES.length; index += 1) {
            const text_case = TEXT_CASES[index]

            assert(text_case !== undefined)

            const text = activity_text(event_build(text_case))

            expect(text.charAt(0)).toBe(text.charAt(0).toLowerCase())
            expect(text.endsWith('.')).toBe(false)
        }
    })
})


function detail_arbitrary(): fc.Arbitrary<IssueDetail> {
    assert(EVENT_KINDS.length > 0)
    assert(EVENT_KINDS.includes('comment'))

    const moment = fc.integer({ max: 1000, min: 0 })
    const event = fc.record({ at_ms: moment, kind: fc.constantFrom(...EVENT_KINDS) })
    const events = fc.array(event, { maxLength: ENTRY_COUNT_MAX })
    const comments = fc.array(moment, { maxLength: ENTRY_COUNT_MAX })

    return fc.tuple(events, comments).map(([records, times]) => {
        assert(records.length <= ENTRY_COUNT_MAX)
        assert(times.length <= ENTRY_COUNT_MAX)

        const event_list = records.map((record, index) => ({
            actor: ACTOR,
            at_ms: record.at_ms,
            issue: KEY,
            kind: record.kind,
            sequence: index + 1,
            value_new: '',
            value_old: '',
        }))

        const comment_list = times.map((created_ms, index) => ({
            actor: ACTOR,
            body: 'Reproduced on the second tab.',
            created_ms,
            issue: KEY,
            sequence: index + 1,
        }))

        return detail_build(event_list, comment_list)
    })
}

function detail_build(events: readonly IssueEvent[], comments: readonly Comment[]): IssueDetail {
    assert(events.length <= ENTRY_COUNT_MAX)
    assert(comments.length <= ENTRY_COUNT_MAX)

    return { comments: [...comments], events: [...events], issue: ISSUE }
}

function entry_time(entry: ActivityEntry): number {
    assert(entry.id.length > 0)
    assert(entry.id.startsWith(`${entry.kind}:`))

    if (entry.kind === 'comment') return entry.comment.created_ms

    return entry.event.at_ms
}

function event_build(text_case: TextCase): IssueEvent {
    assert(text_case.text.length > 0)
    assert(EVENT_KINDS.includes(text_case.kind))

    return {
        actor: ACTOR,
        at_ms: 0,
        issue: KEY,
        kind: text_case.kind,
        sequence: 1,
        value_new: text_case.value_new,
        value_old: text_case.value_old,
    }
}

function is_comment_event(entry: ActivityEntry): boolean {
    assert(entry.id.length > 0)
    assert(entry.id.startsWith(`${entry.kind}:`))

    if (entry.kind === 'comment') return false

    return entry.event.kind === 'comment'
}

function is_time_ordered(entries: readonly ActivityEntry[]): boolean {
    assert(entries.length <= ENTRY_COUNT_MAX * 2)
    assert(entries.every((entry) => entry.id.length > 0))

    for (let index = 1; index < entries.length; index += 1) {
        const previous = entries[index - 1]
        const entry = entries[index]

        assert(previous !== undefined)
        assert(entry !== undefined)

        if (entry_time(previous) > entry_time(entry)) return false
    }

    return true
}

function text_compare(left: string, right: string): number {
    assert(left.length > 0)
    assert(right.length > 0)

    return left.localeCompare(right)
}
