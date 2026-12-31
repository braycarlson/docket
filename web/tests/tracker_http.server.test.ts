import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { actor_from } from '../src/domain/issue'
import { ISSUE_COUNT_MAX } from '../src/domain/limits'
import { assert } from '../src/lib/assert'
import { TrackerFake } from '../src/tracker/tracker_fake'
import { TrackerHTTP } from '../src/tracker/tracker_http'
import { ChangeRecorder, masked } from './support/change_recorder'
import {
    key_missing,
    operation_apply,
    OPERATION_KINDS,
    operation_random,
    script_operations,
} from './support/operations'
import { Random } from './support/random'
import { server_start, server_stop } from './support/server'
import type { Issue } from '../src/domain/issue'
import type { IssueDetail, Snapshot, Tracker, TrackerResult } from '../src/tracker/tracker'
import type { Clock } from '../src/tracker/tracker_fake'
import type { Operation } from './support/operations'
import type { Server } from './support/server'


interface Outcome {
    readonly kind: Operation['kind']
    readonly ok: boolean
}

interface Pending {
    readonly expected: Promise<TrackerResult<unknown>>
    readonly found: Promise<TrackerResult<unknown>>
}

interface Side {
    readonly offset: number
    readonly recorder: ChangeRecorder
    readonly tracker: Tracker
}

interface Sides {
    readonly fake: Side
    readonly http: Side
}

interface Step {
    readonly operation: Operation
    readonly sides: Sides
}

interface Settled {
    readonly ok: boolean
    readonly step: Step
}


const ACTOR = actor_from('you')
const NOW_MS = 1_795_975_200_000
const OPERATION_COUNT = 500
const RANDOM_SEED = 20_261_129


class Fixture {
    #directory = ''
    #server: Server | undefined = undefined
    public readonly fake = new TrackerFake(clock_fixed(), ACTOR)
    public readonly recorder = new ChangeRecorder()

    public get side(): Side {
        return { offset: 0, recorder: this.recorder, tracker: this.fake }
    }

    public async crash(): Promise<void> {
        const server = this.#server

        assert(server !== undefined)
        assert(this.recorder.changes.length > 0, 'the crash test needs the first test\'s state')

        return fixture_crash(this, fixture_restart(server_stop(server), this))
    }

    public current(): Server {
        const server = this.#server

        assert(server !== undefined)
        assert(server.origin.length > 0)

        return server
    }


    public async differential(): Promise<void> {
        const server = this.#server

        assert(server !== undefined)
        assert(this.fake.snapshot_now().sequence === 0)

        return fixture_differential(this, side_open(server, this.side))
    }

    public async directory_remove(): Promise<void> {
        assert(this.#directory.startsWith(tmpdir()))
        assert(this.#directory.length > tmpdir().length)

        return rm(this.#directory, { force: true, recursive: true })
    }

    public replaced(server: Server): void {
        assert(server.origin.length > 0)
        assert(this.#server !== server)

        this.#server = server
    }

    public async serve(): Promise<Server> {
        assert(this.#directory.length > 0)
        assert(this.#directory.startsWith(tmpdir()))

        return server_start(this.#directory, 0)
    }

    public async start(): Promise<void> {
        const directory = await mkdtemp(path.join(tmpdir(), 'docket-'))

        assert(directory.length > 0)
        assert(this.#server === undefined)

        this.#directory = directory
        this.fake.listen(this.recorder)

        return fixture_serve(this, server_start(directory, 0))
    }

    public async stop(): Promise<void> {
        const server = this.#server

        assert(server !== undefined)
        assert(this.#directory.startsWith(tmpdir()))

        return fixture_remove(server_stop(server), this)
    }
}


describe('the HTTP tracker against the docket server', () => {
    const fixture = new Fixture()
    const differential = fixture.differential.bind(fixture)
    const crash = fixture.crash.bind(fixture)

    beforeAll(fixture.start.bind(fixture))
    afterAll(fixture.stop.bind(fixture))

    test('answers every operation, change, and read the way the fake does', differential)
    test('replays its journal after a crash and keeps streaming', crash)
    test('resets a stream whose server lost its changes', fixture_reset.bind(undefined, fixture))
})


function coverage_gaps(outcomes: readonly Outcome[]): readonly string[] {
    assert(outcomes.length > 0)
    assert(OPERATION_KINDS.length > 0)

    const passed = outcomes.filter((outcome) => outcome.ok)
    const failed = outcomes.filter((outcome) => !outcome.ok)
    const accepted = new Set(passed.map((outcome) => outcome.kind))
    const refused = new Set(failed.map((outcome) => outcome.kind))
    const unaccepted = OPERATION_KINDS.filter((kind) => !accepted.has(kind))
    const unrefused = OPERATION_KINDS.filter((kind) => !refused.has(kind))

    return [
        ...unaccepted.map((kind) => `${kind} was never accepted`),
        ...unrefused.map((kind) => `${kind} was never refused`),
    ]
}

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

async function details_settle(
    pending: Promise<TrackerResult<IssueDetail>[]>,
    expected: readonly TrackerResult<IssueDetail>[],
): Promise<void> {
    const found = await pending

    assert(found.length === expected.length)
    assert(expected.every((detail) => detail.ok))

    expect(masked(found)).toStrictEqual(masked(expected))
}

async function fixture_crash(fixture: Fixture, pending: Promise<Server>): Promise<void> {
    const server = await pending

    assert(server.origin.length > 0)
    assert(fixture.fake.snapshot_now().issues.length > 0)

    fixture.replaced(server)

    const http = await side_open(server, fixture.side)
    const key = fixture.fake.snapshot_now().issues[0]?.key ?? key_missing()

    await reads_check(fixture.fake, http.tracker)
    const operation: Operation = { body: 'Fixed it.', key, kind: 'comment_add' }

    const outcomes = await steps_check({ fake: fixture.side, http }, [operation])

    expect(outcomes).toStrictEqual([{ kind: 'comment_add', ok: true }])
    expect(http.recorder.changes.length).toBeGreaterThan(0)
    expect(http.recorder.resets).toBe(0)
}

async function fixture_differential(fixture: Fixture, pending: Promise<Side>): Promise<void> {
    const http = await pending

    assert(http.offset === 0)
    assert(fixture.recorder.changes.length === 0)

    const sides: Sides = { fake: fixture.side, http }
    const scripted = await steps_check(sides, script_operations())
    const random = await steps_random(sides, new Random(RANDOM_SEED))

    await reads_check(fixture.fake, http.tracker)

    expect(http.recorder.resets).toBe(0)
    expect(coverage_gaps(scripted)).toStrictEqual([])
    expect(coverage_gaps(random)).toStrictEqual([])
}

async function fixture_remove(pending: Promise<void>, fixture: Fixture): Promise<void> {
    await pending

    assert(fixture.recorder.resets === 0)
    assert(fixture.fake.snapshot_now().sequence >= 0)

    return fixture.directory_remove()
}

async function fixture_restart(pending: Promise<void>, fixture: Fixture): Promise<Server> {
    await pending

    assert(fixture.recorder.changes.length > 0)
    assert(fixture.recorder.resets === 0)

    return fixture.serve()
}

async function fixture_reset(fixture: Fixture): Promise<void> {
    const server = fixture.current()
    const http = await side_open(server, fixture.side)
    const origin = new URL(server.origin)
    const port = Number(origin.port)
    const directory = await mkdtemp(path.join(tmpdir(), 'docket-'))

    await server_stop(server)

    const replacement = await server_start(directory, port)

    fixture.replaced(replacement)

    const resets = await http.recorder.reset_reached()
    const snapshot = await http.tracker.snapshot()

    expect(resets).toBe(1)
    expect(snapshot).toStrictEqual({
        ok: true,
        value: { issues: [], labels: [], projects: [], sequence: 0 },
    })

    const created = await http.tracker.project_create({ key: 'OPS', name: 'Operations' })
    const delivered = await http.recorder.reach(1)

    expect(created.ok).toBe(true)
    expect(delivered).toBe(1)
    expect(http.recorder.changes).toStrictEqual([masked({
        kind: 'project_saved',
        project: { created_ms: 0, key: 'OPS', name: 'Operations' },
        sequence: 1,
    })])

    await rm(directory, { force: true, recursive: true })
}

async function fixture_serve(fixture: Fixture, pending: Promise<Server>): Promise<void> {
    const server = await pending

    assert(server.origin.length > 0)
    assert(fixture.recorder.changes.length === 0)

    fixture.replaced(server)
}

function issue_order(left: Issue, right: Issue): number {
    assert(left.key.length > 0)
    assert(right.key.length > 0)

    return left.key.localeCompare(right.key)
}

async function random_step(sides: Sides, random: Random): Promise<Outcome> {
    assert(sides.fake.tracker instanceof TrackerFake)
    assert(sides.http.recorder.resets === 0)

    const operation = operation_random(random, sides.fake.tracker.snapshot_now())

    return step_check(sides, operation)
}

async function reads_check(fake: TrackerFake, http: Tracker): Promise<void> {
    assert(fake.snapshot_now().sequence >= 0)
    assert(typeof http.snapshot === 'function')

    return reads_settle(http.snapshot(), fake, http)
}

async function reads_settle(
    pending: Promise<TrackerResult<Snapshot>>,
    fake: TrackerFake,
    http: Tracker,
): Promise<void> {
    const found = await pending

    assert(found.ok, 'the server refused the snapshot')
    assert(typeof http.issue_detail === 'function')

    const expected = fake.snapshot_now()

    expect(snapshot_masked(found.value)).toStrictEqual(snapshot_masked(expected))

    const keys = expected.issues.map((issue) => issue.key)
    const details = keys.map((key) => fake.issue_detail_at(key))
    const pendings = keys.map(async (key) => http.issue_detail(key))

    return details_settle(Promise.all(pendings), details)
}

async function side_open(server: Server, fake: Side): Promise<Side> {
    assert(server.origin.length > 0)
    assert(fake.offset === 0)

    const tracker = new TrackerHTTP(server.origin)
    const recorder = new ChangeRecorder()

    tracker.listen(recorder)

    const side: Side = { offset: fake.recorder.changes.length, recorder, tracker }

    return side_settle(tracker.snapshot(), side)
}

async function side_settle(pending: Promise<TrackerResult<Snapshot>>, side: Side): Promise<Side> {
    const result = await pending

    assert(result.ok, 'the server refused the first snapshot')
    assert(side.offset >= 0)

    return side
}

function snapshot_masked(snapshot: Snapshot): unknown {
    assert(snapshot.sequence >= 0)
    assert(snapshot.issues.length <= ISSUE_COUNT_MAX)

    return masked({
        issues: snapshot.issues.toSorted(issue_order),
        labels: snapshot.labels,
        projects: snapshot.projects,
        sequence: snapshot.sequence,
    })
}

async function step_check(sides: Sides, operation: Operation): Promise<Outcome> {
    assert(operation.kind.length > 0)
    assert(sides.fake.offset <= sides.http.offset)

    const expected = operation_apply(sides.fake.tracker, operation)
    const found = operation_apply(sides.http.tracker, operation)

    return step_settle({ expected, found }, { operation, sides })
}

async function step_settle(pending: Pending, step: Step): Promise<Outcome> {
    const [expected, found] = await Promise.all([pending.expected, pending.found])

    assert(step.operation.kind.length > 0)
    assert(step.sides.http.offset <= step.sides.fake.recorder.changes.length)

    expect(masked(found), JSON.stringify(step.operation)).toStrictEqual(masked(expected))

    const { fake, http } = step.sides
    const count = fake.recorder.changes.length - http.offset

    return stream_settle(http.recorder.reach(count), { ok: expected.ok, step })
}

async function steps_check(
    sides: Sides,
    operations: readonly Operation[],
): Promise<readonly Outcome[]> {
    assert(operations.length > 0)
    assert(operations.length <= OPERATION_COUNT)
    assert(sides.http.recorder.resets === 0)

    const results = Array.fromAsync(operations, step_check.bind(undefined, sides))

    return steps_settle(results, operations.length)
}

async function steps_random(sides: Sides, random: Random): Promise<readonly Outcome[]> {
    assert(sides.fake.offset === 0)
    assert(sides.http.recorder.resets === 0)

    const steps = Array.from({ length: OPERATION_COUNT }).keys()
    const results = Array.fromAsync(steps, random_step.bind(undefined, sides, random))

    return steps_settle(results, OPERATION_COUNT)
}

async function steps_settle(
    pending: Promise<Outcome[]>,
    count: number,
): Promise<readonly Outcome[]> {
    const outcomes = await pending

    assert(outcomes.length === count)
    assert(outcomes.every((outcome) => outcome.kind.length > 0))

    return outcomes
}

async function stream_settle(pending: Promise<number>, settled: Settled): Promise<Outcome> {
    const reached = await pending

    assert(settled.step.sides.http.recorder.resets === 0, 'the server reset the change stream')
    assert(reached >= 0)

    const { operation, sides } = settled.step
    const expected = sides.fake.recorder.changes.slice(sides.http.offset)

    expect(sides.http.recorder.changes, JSON.stringify(operation)).toStrictEqual(expected)

    return { kind: operation.kind, ok: settled.ok }
}
