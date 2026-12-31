import { describe, expect, test } from 'vitest'

import { actor_from } from '../domain/issue'
import { project_key_from } from '../domain/issue_key'
import {
    COMMENT_COUNT_MAX,
    COMMENT_COUNT_PER_ISSUE_MAX,
    COMMENT_LENGTH_MAX,
    COMMENT_TEXT_BYTES_MAX,
    EVENT_COUNT_MAX,
    EVENT_DROP_DIVISOR,
    ISSUE_NUMBER_MAX,
} from '../domain/limits'
import { assert } from '../lib/assert'
import { TrackerFake } from './tracker_fake'
import type { IssueKey, Status } from '../domain/issue'
import type { IssueDraft, ProblemField, TrackerFailure } from './tracker'
import type { Clock } from './tracker_fake'


const ACTOR = actor_from('you')
const BODY_SHORT = 'Reproduced on the second tab.'
const BROKEN = 'Half of a pair \u{D83D} here'
const NOW_MS = 1_795_975_200_000
const POINT_FOUR_BYTES = String.fromCodePoint(0x2_00_00)
const PROJECT = project_key_from('WEB')
const STATUSES_ALTERNATING: readonly Status[] = Object.freeze(['todo', 'in_progress'])
const TIMEOUT_MS = 120_000
const UTF8 = Object.freeze(new TextEncoder())

const BROKEN_TITLE = failure_of('title', 'Title has a broken character; remove it.')
const COMMENTS_FULL = failure_of('comment', 'The tracker holds 100000 comments, its limit.')
const NUMBERS_USED = failure_of('project', 'Project WEB has used its last issue number.')
const STORAGE_FULL = failure_of('comment', 'The tracker\'s comment storage is full.')
const TITLE_EMPTY = failure_of('title', 'Title is empty.')


describe('the fake mirrors the server history limits', () => {
    test(
        'refuses a comment past the comment limit until an issue is deleted',
        { timeout: TIMEOUT_MS },
        comments_limit_check,
    )

    test(
        'fills the comment storage to the byte and refuses an overflow',
        { timeout: TIMEOUT_MS },
        storage_limit_check,
    )

    test(
        'drops the oldest sixteenth of the events when the log is full',
        { timeout: TIMEOUT_MS },
        events_drop_check,
    )

    test('refuses an issue once its project has used the last number', numbers_limit_check)
    test('refuses broken characters before any other rule', encoding_check)
})


function clock_fixed(): Clock {
    const clock = {
        now_ms(): number {
            return NOW_MS
        },
    }

    assert(clock.now_ms() === NOW_MS)
    assert(Number.isSafeInteger(clock.now_ms()))

    return clock
}

function comments_limit_check(): void {
    const tracker = tracker_fresh()
    const issue_count = COMMENT_COUNT_MAX / COMMENT_COUNT_PER_ISSUE_MAX
    const keys = issues_create(tracker, issue_count + 1)

    for (let index = 0; index < COMMENT_COUNT_MAX; index += 1) {
        const key = keys[Math.floor(index / COMMENT_COUNT_PER_ISSUE_MAX)]

        assert(key !== undefined)
        assert(tracker.comment_add_at(key, BODY_SHORT, ACTOR, NOW_MS).ok)
    }

    const [first] = keys
    const spare = keys[issue_count]

    assert(first !== undefined)
    assert(spare !== undefined)

    expect(tracker.comment_add_at(spare, BODY_SHORT, ACTOR, NOW_MS)).toStrictEqual(COMMENTS_FULL)
    expect(tracker.issue_delete_at(first, ACTOR, NOW_MS).ok).toBe(true)
    expect(tracker.comment_add_at(spare, BODY_SHORT, ACTOR, NOW_MS).ok).toBe(true)
}

function draft_of(title: string): IssueDraft {
    assert(title.length <= COMMENT_LENGTH_MAX)
    assert(PROJECT.length > 0)

    return {
        blocked_by: [],
        description: '',
        estimate_minutes: undefined,
        labels: [],
        parent: undefined,
        priority: 'none',
        project: PROJECT,
        status: 'todo',
        title,
    }
}

function encoding_check(): void {
    const tracker = tracker_fresh()
    const [key] = issues_create(tracker, 1)

    assert(key !== undefined)

    const missing = { ...draft_of(BROKEN), project: project_key_from('API') }
    const change = { field: 'title', value: BROKEN } as const

    expect(tracker.issue_create_at(missing, ACTOR, NOW_MS)).toStrictEqual(BROKEN_TITLE)
    expect(tracker.issue_change_at(key, change, ACTOR, NOW_MS)).toStrictEqual(BROKEN_TITLE)
    expect(tracker.comment_add_at(key, BROKEN, ACTOR, NOW_MS).ok).toBe(false)
    expect(tracker.snapshot_now().issues).toHaveLength(1)
}

function events_drop_check(): void {
    const tracker = tracker_fresh()
    const [key] = issues_create(tracker, 1)

    assert(key !== undefined)

    for (let index = 1; index <= EVENT_COUNT_MAX; index += 1) {
        const value = STATUSES_ALTERNATING[index % STATUSES_ALTERNATING.length]

        assert(value !== undefined)

        if (index === EVENT_COUNT_MAX) {
            const full = tracker.issue_detail_at(key)

            assert(full.ok)

            expect(full.value.events).toHaveLength(EVENT_COUNT_MAX)
            expect(full.value.events[0]?.sequence).toBe(1)
        }

        assert(tracker.issue_change_at(key, { field: 'status', value }, ACTOR, NOW_MS).ok)
    }

    const dropped = Math.floor(EVENT_COUNT_MAX / EVENT_DROP_DIVISOR)
    const detail = tracker.issue_detail_at(key)

    assert(detail.ok)

    expect(detail.value.events).toHaveLength(EVENT_COUNT_MAX - dropped + 1)
    expect(detail.value.events[0]?.sequence).toBe(dropped + 1)
    expect(detail.value.events.at(-1)?.sequence).toBe(EVENT_COUNT_MAX + 1)
}

function failure_of(field: ProblemField, message: string): TrackerFailure {
    assert(field.length > 0)
    assert(message.endsWith('.'))

    return { ok: false, problem: { field, message } }
}

function issues_create(tracker: TrackerFake, count: number): IssueKey[] {
    assert(Number.isSafeInteger(count))
    assert(count > 0)

    const keys: IssueKey[] = []

    for (let index = 0; index < count; index += 1) {
        const result = tracker.issue_create_at(draft_of('Retry failed uploads'), ACTOR, NOW_MS)

        assert(result.ok)

        keys.push(result.value.key)
    }

    return keys
}

function numbers_limit_check(): void {
    const tracker = tracker_fresh()

    tracker.issue_numbers_skip(PROJECT, ISSUE_NUMBER_MAX - 1)

    const last = tracker.issue_create_at(draft_of('Cache the avatar'), ACTOR, NOW_MS)

    assert(last.ok)

    const used = tracker.issue_create_at(draft_of('Cache the avatar'), ACTOR, NOW_MS)
    const untitled = tracker.issue_create_at(draft_of(''), ACTOR, NOW_MS)

    expect(last.value.key).toBe('WEB-9999999')
    expect(used).toStrictEqual(NUMBERS_USED)
    expect(untitled).toStrictEqual(TITLE_EMPTY)
}

function storage_limit_check(): void {
    const tracker = tracker_fresh()
    const body = POINT_FOUR_BYTES.repeat(COMMENT_LENGTH_MAX)
    const body_bytes = UTF8.encode(body).length
    const count = Math.floor(COMMENT_TEXT_BYTES_MAX / body_bytes)
    const room = COMMENT_TEXT_BYTES_MAX - (count * body_bytes)
    const keys = issues_create(tracker, Math.ceil((count + 2) / COMMENT_COUNT_PER_ISSUE_MAX))
    const last = keys.at(-1)

    assert(last !== undefined)
    assert(room > 0)
    assert(room % 4 === 0)

    for (let index = 0; index < count; index += 1) {
        const key = keys[Math.floor(index / COMMENT_COUNT_PER_ISSUE_MAX)]

        assert(key !== undefined)
        assert(tracker.comment_add_at(key, body, ACTOR, NOW_MS).ok)
    }

    const filler = POINT_FOUR_BYTES.repeat(room / 4)

    expect(tracker.comment_add_at(last, body, ACTOR, NOW_MS)).toStrictEqual(STORAGE_FULL)
    expect(tracker.comment_add_at(last, filler, ACTOR, NOW_MS).ok).toBe(true)
    expect(tracker.comment_add_at(last, 'Fixed it.', ACTOR, NOW_MS)).toStrictEqual(STORAGE_FULL)
}

function tracker_fresh(): TrackerFake {
    const tracker = new TrackerFake(clock_fixed(), ACTOR)

    assert(tracker.project_create_at({ key: PROJECT, name: 'Web App' }, NOW_MS).ok)
    assert(tracker.snapshot_now().projects.length === 1)

    return tracker
}
