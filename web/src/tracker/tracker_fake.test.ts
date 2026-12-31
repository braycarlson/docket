import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { actor_from, is_status_closed, PRIORITIES, STATUSES } from '../domain/issue'
import { issue_key_parse, project_key_from } from '../domain/issue_key'
import { PARENT_DEPTH_MAX } from '../domain/limits'
import { label_name_from } from '../domain/text_rules'
import { assert, fail } from '../lib/assert'
import { TrackerFake } from './tracker_fake'
import { seed_apply } from './tracker_seed'
import type { Issue, IssueKey, Priority, ProjectKey, Status } from '../domain/issue'
import type {
    IssueChange,
    IssueDetail,
    Snapshot,
    TrackerChange,
    TrackerListener,
    TrackerResult,
} from './tracker'
import type { Clock } from './tracker_fake'


type OperationKind =
    | 'blockers'
    | 'comment'
    | 'create'
    | 'delete'
    | 'labels'
    | 'parent'
    | 'priority'
    | 'status'

interface Operation {
    readonly kind: OperationKind
    readonly pick: number
    readonly picks: readonly number[]
    readonly priority: Priority
    readonly project: number
    readonly status: Status
}

interface OperationContext {
    readonly at_ms: number
    readonly keys: readonly IssueKey[]
    readonly operation: Operation
}

interface TrackerRead {
    readonly details: readonly TrackerResult<IssueDetail>[]
    readonly snapshot: Snapshot
}


const ACTOR = actor_from('you')
const LABELS = Object.freeze([label_name_from('bug'), label_name_from('ux')])
const NOW_MS = 1_795_975_200_000
const OPERATION_COUNT_MAX = 60
const PICK_MAX = 100

const PROJECTS: readonly ProjectKey[] = Object.freeze([
    project_key_from('API'),
    project_key_from('WEB'),
])

const STEP_MS = 60_000


class ChangeMirror implements TrackerListener {
    readonly #tracker: TrackerFake
    public readonly issues = new Map<IssueKey, Issue>()
    public readonly reads: TrackerRead[] = []
    public readonly sequences: number[] = []

    public constructor(tracker: TrackerFake) {
        assert(tracker.snapshot_now().sequence >= 0)

        this.#tracker = tracker
    }

    public tracker_changed(change: TrackerChange): void {
        assert(change.sequence > 0)
        assert(change.kind.length > 0)

        this.sequences.push(change.sequence)
        this.reads.push(tracker_read(this.#tracker))

        if (change.kind === 'issue_saved') {
            this.issues.set(change.issue.key, change.issue)
        } else if (change.kind === 'issue_deleted') {
            const is_deleted = this.issues.delete(change.key)

            assert(is_deleted)
        } else {
            assert(change.sequence > this.sequences.length - 1)
        }
    }

    public tracker_reset(): void {
        assert(this.reads.length === this.sequences.length)

        fail('the fake reset its listeners, which only a server stream does')
    }
}


describe('the seeded fake', () => {
    test('applies every seed record and keeps the invariants', () => {
        const tracker = new TrackerFake(clock_fixed(), ACTOR)

        seed_apply(tracker, NOW_MS)

        const snapshot = tracker.snapshot_now()

        expect(snapshot.projects).toHaveLength(3)
        expect(snapshot.issues.length).toBeGreaterThan(30)

        invariants_check(snapshot)
    })
})

describe('random operations', () => {
    test('keep the invariants, rebuild from the change stream, and notify after each write', () => {
        const operations = fc.array(operation_arbitrary(), { maxLength: OPERATION_COUNT_MAX })

        const details = fc.check(fc.property(operations, operations_hold))

        expect(details.errorInstance).toBeNull()
        expect(details.numRuns).toBeGreaterThan(0)
    })

    test('a rejected write changes nothing', () => {
        const tracker = tracker_fresh()

        operations_apply(tracker, [operation_create()])

        const before = tracker.snapshot_now()
        const key = before.issues[0]?.key

        assert(key !== undefined)

        const result = tracker.issue_change_at(
            key,
            { field: 'title', value: 'A comprehensive fix' },
            ACTOR,
            NOW_MS + STEP_MS,
        )

        expect(result.ok).toBe(false)
        expect(tracker.snapshot_now()).toStrictEqual(before)
    })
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

function invariants_check(snapshot: Snapshot): void {
    assert(snapshot.sequence >= 0)

    const keys = new Set(snapshot.issues.map((issue) => issue.key))

    expect(keys.size).toBe(snapshot.issues.length)

    for (let index = 0; index < snapshot.issues.length; index += 1) {
        const issue = snapshot.issues[index]

        assert(issue !== undefined)

        expect(issue.updated_ms).toBeGreaterThanOrEqual(issue.created_ms)
        expect(issue.closed_ms !== undefined).toBe(is_status_closed(issue.status))
        expect(issue.blocked_by.every((key) => keys.has(key))).toBe(true)
        expect(issue.blocked_by.includes(issue.key)).toBe(false)
        expect(issue.parent === undefined || keys.has(issue.parent)).toBe(true)
        expect(issue_key_parse(issue.key)?.project).toBe(issue.project)
        expect(parent_depth_reference(snapshot, issue)).toBeLessThanOrEqual(PARENT_DEPTH_MAX)
    }
}

function issues_sorted(issues: readonly Issue[]): readonly Issue[] {
    assert(issues.every((issue) => issue.key.length > 0))
    const keys = new Set(issues.map((issue) => issue.key))

    assert(keys.size === issues.length)

    return issues.toSorted((left, right) => left.key.localeCompare(right.key))
}

function operation_apply(tracker: TrackerFake, context: OperationContext): void {
    assert(Number.isSafeInteger(context.at_ms))
    assert(context.keys.length <= OPERATION_COUNT_MAX)

    const { at_ms, keys, operation } = context

    if (operation.kind === 'create') {
        const project = PROJECTS[operation.project % PROJECTS.length] ?? project_key_from('API')

        const draft = {
            blocked_by: operation_others(keys, operation).slice(0, 2),
            description: '',
            estimate_minutes: undefined,
            labels: [],
            parent: undefined,
            priority: operation.priority,
            project,
            status: operation.status,
            title: 'Fix the parser',
        }

        tracker.issue_create_at(draft, ACTOR, at_ms)

        return
    }

    const key = keys[operation.pick % Math.max(1, keys.length)]

    if (key !== undefined) operation_apply_existing(tracker, key, context)
}

function operation_apply_existing(
    tracker: TrackerFake,
    key: IssueKey,
    context: OperationContext,
): void {
    assert(key.length > 0)
    assert(context.keys.includes(key))

    const others = operation_others(context.keys, context.operation)
    const change = operation_change(context.operation, others)

    if (change !== undefined) {
        tracker.issue_change_at(key, change, ACTOR, context.at_ms)
    } else if (context.operation.kind === 'comment') {
        tracker.comment_add_at(key, 'Reproduced on the second tab.', ACTOR, context.at_ms)
    } else {
        tracker.issue_delete_at(key, ACTOR, context.at_ms)
    }
}

function operation_arbitrary(): fc.Arbitrary<Operation> {
    assert(PRIORITIES.length > 0)
    assert(STATUSES.length > 0)

    const kinds: readonly OperationKind[] = [
        'blockers',
        'comment',
        'create',
        'create',
        'delete',
        'labels',
        'parent',
        'priority',
        'status',
    ]

    return fc.record({
        kind: fc.constantFrom(...kinds),
        pick: fc.nat(PICK_MAX),
        picks: fc.array(fc.nat(PICK_MAX), { maxLength: 3 }),
        priority: fc.constantFrom(...PRIORITIES),
        project: fc.nat(1),
        status: fc.constantFrom(...STATUSES),
    })
}

function operation_change(
    operation: Operation,
    others: readonly IssueKey[],
): IssueChange | undefined {
    assert(operation.pick >= 0)
    assert(others.length <= operation.picks.length)

    switch (operation.kind) {
        case 'blockers': {
            return { field: 'blocked_by', value: others }
        }

        case 'labels': {
            return { field: 'labels', value: LABELS.slice(0, operation.pick % 3) }
        }

        case 'parent': {
            return { field: 'parent', value: others[0] }
        }

        case 'priority': {
            return { field: 'priority', value: operation.priority }
        }

        case 'status': {
            return { field: 'status', value: operation.status }
        }

        case 'comment': {
            return undefined
        }

        case 'create': {
            return undefined
        }

        case 'delete': {
            return undefined
        }

        default: {
            return undefined
        }
    }
}

function operation_create(): Operation {
    assert(PROJECTS.length > 0)
    assert(STATUSES.includes('todo'))

    return { kind: 'create', pick: 0, picks: [], priority: 'high', project: 0, status: 'todo' }
}

function operation_others(keys: readonly IssueKey[], operation: Operation): IssueKey[] {
    assert(keys.length <= OPERATION_COUNT_MAX)
    assert(operation.picks.length <= 3)

    const others = new Set<IssueKey>()

    for (let index = 0; index < operation.picks.length; index += 1) {
        const pick = operation.picks[index] ?? 0
        const key = keys[pick % Math.max(1, keys.length)]

        if (key !== undefined) others.add(key)
    }

    return others.values().toArray()
}

function operations_apply(tracker: TrackerFake, operations: readonly Operation[]): void {
    assert(operations.length <= OPERATION_COUNT_MAX)
    assert(Number.isSafeInteger(NOW_MS))

    for (let index = 0; index < operations.length; index += 1) {
        const operation = operations[index]

        assert(operation !== undefined)

        const keys = tracker.snapshot_now().issues.map((issue) => issue.key)

        operation_apply(tracker, { at_ms: NOW_MS + (index * STEP_MS), keys, operation })
    }
}

function operations_hold(operations: readonly Operation[]): void {
    expect(operations.length).toBeLessThanOrEqual(OPERATION_COUNT_MAX)

    const tracker = tracker_fresh()
    const mirror = new ChangeMirror(tracker)

    tracker.listen(mirror)

    for (let index = 0; index < operations.length; index += 1) {
        const operation = operations[index]

        assert(operation !== undefined)

        const keys = tracker.snapshot_now().issues.map((issue) => issue.key)

        operation_apply(tracker, { at_ms: NOW_MS + (index * STEP_MS), keys, operation })

        const finished = tracker_read(tracker)

        for (let read_index = 0; read_index < mirror.reads.length; read_index += 1) {
            expect(mirror.reads[read_index]).toStrictEqual(finished)
        }

        mirror.reads.length = 0
    }

    const snapshot = tracker.snapshot_now()

    invariants_check(snapshot)

    const mirrored = issues_sorted(mirror.issues.values().toArray())

    expect(mirrored).toStrictEqual(issues_sorted(snapshot.issues))
    expect(mirror.sequences).toStrictEqual(mirror.sequences.toSorted((left, right) => left - right))
}

function parent_depth_reference(snapshot: Snapshot, issue: Issue): number {
    assert(snapshot.issues.includes(issue))
    assert(issue.key.length > 0)

    const parents = new Map(snapshot.issues.map((candidate) => [candidate.key, candidate.parent]))
    let current = issue.parent

    for (let depth = 0; depth <= snapshot.issues.length; depth += 1) {
        if (current === undefined) {
            assert(depth < snapshot.issues.length)

            return depth
        }

        current = parents.get(current)
    }

    return Infinity
}

function tracker_read(tracker: TrackerFake): TrackerRead {
    const snapshot = tracker.snapshot_now()
    const details = snapshot.issues.map((issue) => tracker.issue_detail_at(issue.key))

    assert(details.every((detail) => detail.ok))
    assert(details.length === snapshot.issues.length)

    return { details, snapshot }
}

function tracker_fresh(): TrackerFake {
    const tracker = new TrackerFake(clock_fixed(), ACTOR)

    const projects = [
        tracker.project_create_at({ key: 'API', name: 'Billing API' }, NOW_MS),
        tracker.project_create_at({ key: 'WEB', name: 'Web App' }, NOW_MS),
    ]

    assert(projects.every((result) => result.ok))
    assert(tracker.label_create_at('bug').ok)
    assert(tracker.label_create_at('ux').ok)

    return tracker
}
