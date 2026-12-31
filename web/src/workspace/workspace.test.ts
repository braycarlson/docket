import fc from 'fast-check'
import { createRoot, flush } from 'solid-js'
import { describe, expect, test } from 'vitest'

import { actor_from, STATUSES } from '../domain/issue'
import { project_key_from } from '../domain/issue_key'
import { ISSUE_COUNT_MAX, PROJECT_COUNT_MAX } from '../domain/limits'
import { assert, fail, unreachable } from '../lib/assert'
import { TrackerFake } from '../tracker/tracker_fake'
import { keyboard_run } from './actions'
import { GROUPS_COLLAPSED_DEFAULT } from './groups_collapsed'
import { RouterFake } from './router_fake'
import { Workspace } from './workspace'
import type { IssueKey, ProjectKey, Status } from '../domain/issue'
import type {
    IssueChange,
    IssueDraft,
    ListenerID,
    Snapshot,
    TrackerChange,
    TrackerListener,
} from '../tracker/tracker'
import type { Clock } from '../tracker/tracker_fake'
import type { Route } from './router'


interface Fixture {
    readonly tracker: TrackerFake
    readonly workspace: Workspace
}

interface IssueSeed {
    readonly project: number
    readonly status: Status
}

interface RouteFixture {
    readonly router: RouterFake
    readonly workspace: Workspace
}

interface SectionKeys {
    readonly active: readonly ProjectKey[]
    readonly inactive: readonly ProjectKey[]
}

interface StatusStep {
    readonly is_remote: boolean
    readonly issue: number
    readonly status: Status
}

type RouteStep =
    | {
        readonly kind: 'back'
    }
    | {
        readonly kind: 'forward'
    }
    | {
        readonly kind: 'select'
        readonly project: ProjectKey | undefined
    }


const ACTOR = actor_from('you')
const CLOCK: Clock = Object.freeze({ now_ms: Date.now })
const NOW_MS = 1_795_975_200_000
const PROJECT = project_key_from('WEB')
const PROJECT_API = project_key_from('API')
const PROJECT_GONE = project_key_from('GONE')
const PROJECT_OPERATIONS = project_key_from('OPS')
const ROUTE_ALL: Route = Object.freeze({ project: undefined })
const SEED_COUNT_MAX = 8
const STATUSES_CLOSED: readonly Status[] = Object.freeze(['done', 'canceled'])
const STEP_COUNT_MAX = 24
const TITLE_KEPT = 'Retry failed uploads'
const TITLE_LOST = 'Sidebar count is wrong'
const TITLE_MOVED = 'Rate limit the search endpoint'

const BOARD_KEYS: readonly ProjectKey[] = Object.freeze([
    PROJECT,
    PROJECT_API,
    PROJECT_OPERATIONS,
])

const SILENT: TrackerListener = Object.freeze({
    tracker_changed(change: TrackerChange): void {
        assert(change.sequence > 0)
        assert(change.kind.length > 0)
    },
    tracker_reset(): void {
        fail('the fake reset its listeners, which only a server stream does')
    },
})


class TrackerDeaf extends TrackerFake {
    public override listen(listener: TrackerListener): ListenerID {
        assert(listener !== SILENT)
        assert(typeof listener.tracker_reset === 'function')

        return super.listen(SILENT)
    }
}


describe('the workspace', () => {
    test('reloads the snapshot when the stream resets', reset_reload_check)
    test('loads the detail of the issue it opens', detail_load_check)
    test('shows why the open issue could not load', detail_failure_check)
    test('drops a detail that lands after the panel closed', detail_closed_check)
    test('drops a failure for an issue it no longer shows', detail_stale_check)
})

describe('the workspace groups', () => {
    test('opens only in progress by default', group_default_check)
    test('opens the collapsed group of an issue it opens', group_reveal_check)
    test('toggles the panel when the open issue is chosen again', issue_toggle_check)
})

describe('the workspace projects', () => {
    test('splits the projects by open issues and numbers them in that order', project_order_check)
})

describe('the workspace route', () => {
    test('opens the project its route names', route_known_check)
    test('drops a route to a project that does not exist', route_unknown_check)
    test('follows a new issue into its project', route_issue_check)
    test('stays on all issues when it creates an issue', route_issue_all_check)
    test('opens a project it creates', route_project_check)
    test('leaves a project it deletes and drops its issues', route_project_delete_check)
    test('keeps the route and the project in step', route_step_check)
})


async function board_fixture(seeds: readonly IssueSeed[]): Promise<Fixture> {
    assert(seeds.length <= SEED_COUNT_MAX)
    assert(BOARD_KEYS.length > 0)

    const tracker = new TrackerFake(CLOCK, ACTOR)

    for (let index = 0; index < BOARD_KEYS.length; index += 1) {
        const key = BOARD_KEYS[index]

        assert(key !== undefined)

        const created = tracker.project_create_at({ key, name: `Project ${key}` }, NOW_MS)

        assert(created.ok)
    }

    for (let index = 0; index < seeds.length; index += 1) {
        const seed = seeds[index]

        assert(seed !== undefined)

        seed_create(tracker, seed)
    }

    const workspace = createRoot(() => workspace_of(tracker, new RouterFake(ROUTE_ALL)))

    workspace.start()
    await settle()

    assert(workspace.state.is_ready)

    return { tracker, workspace }
}

async function detail_closed_check(): Promise<void> {
    const fixture = await fixture_ready()
    const kept = issue_key_of(fixture, TITLE_KEPT)

    fixture.workspace.issue_open(kept)
    fixture.workspace.issue_close()
    await settle()

    expect(fixture.workspace.state.issue_selected).toBe(kept)
    expect(fixture.workspace.state.detail).toBeUndefined()

    const lost = issue_key_of(fixture, TITLE_LOST)

    fixture.workspace.issue_open(lost)
    fixture.workspace.issue_close()
    await settle()

    expect(fixture.workspace.state.issue_selected).toBe(lost)
    expect(fixture.workspace.state.toast).toBeUndefined()

    fixture.workspace.stop()
}

async function detail_failure_check(): Promise<void> {
    const fixture = await fixture_ready()
    const lost = issue_key_of(fixture, TITLE_LOST)

    fixture.workspace.issue_open(lost)
    await settle()

    expect(fixture.workspace.state.is_open).toBe(true)
    expect(fixture.workspace.state.detail).toBeUndefined()
    expect(fixture.workspace.state.toast).toBe(`${lost} does not exist.`)

    fixture.workspace.stop()
}

async function detail_load_check(): Promise<void> {
    const fixture = await fixture_ready()
    const kept = issue_key_of(fixture, TITLE_KEPT)

    fixture.workspace.issue_open(kept)
    await settle()

    expect(fixture.workspace.state.detail?.issue.key).toBe(kept)
    expect(fixture.workspace.state.toast).toBeUndefined()

    fixture.workspace.stop()
}

async function detail_stale_check(): Promise<void> {
    const fixture = await fixture_ready()
    const kept = issue_key_of(fixture, TITLE_KEPT)
    const lost = issue_key_of(fixture, TITLE_LOST)

    fixture.workspace.issue_open(lost)
    fixture.workspace.issue_open(kept)
    await settle()

    expect(fixture.workspace.state.issue_selected).toBe(kept)
    expect(fixture.workspace.state.detail?.issue.key).toBe(kept)
    expect(fixture.workspace.state.toast).toBeUndefined()

    fixture.workspace.stop()
}

function draft_in(project: ProjectKey, title: string): IssueDraft {
    assert(title.length > 0)
    assert(project.length > 0)

    return {
        blocked_by: [],
        description: '',
        estimate_minutes: undefined,
        labels: [],
        parent: undefined,
        priority: 'none',
        project,
        status: 'todo',
        title,
    }
}

function draft_of(title: string): IssueDraft {
    assert(title.length > 0)
    assert(PROJECT.length > 0)

    return draft_in(PROJECT, title)
}

async function fixture_ready(): Promise<Fixture> {
    const tracker = new TrackerDeaf(CLOCK, ACTOR)
    const project = tracker.project_create_at({ key: PROJECT, name: 'Web App' }, NOW_MS)
    const kept = tracker.issue_create_at(draft_of(TITLE_KEPT), ACTOR, NOW_MS)
    const lost = tracker.issue_create_at(draft_of(TITLE_LOST), ACTOR, NOW_MS)

    assert(project.ok)
    assert(kept.ok)
    assert(lost.ok)

    const workspace = createRoot(() => workspace_of(tracker, new RouterFake(ROUTE_ALL)))

    workspace.start()
    await settle()

    assert(workspace.state.is_ready)

    const deleted = tracker.issue_delete_at(lost.value.key, ACTOR, NOW_MS)

    assert(deleted.ok)
    assert(workspace.state.issues.length === 2, 'the deaf tracker told the workspace')

    return { tracker, workspace }
}

function is_entry_repeated(entries: readonly Route[]): boolean {
    assert(entries.length > 0)
    assert(entries.length <= STEP_COUNT_MAX + 1)

    for (let index = 1; index < entries.length; index += 1) {
        if (entries[index - 1]?.project === entries[index]?.project) return true
    }

    return false
}

function issue_key_of(fixture: Fixture, title: string): IssueKey {
    assert(title.length > 0)
    assert(fixture.workspace.state.is_ready)

    const issue = fixture.workspace.state.issues.find((candidate) => candidate.title === title)

    assert(issue !== undefined, `the workspace holds no issue titled ${title}`)

    return issue.key
}

function issue_seed_arbitrary(): fc.Arbitrary<IssueSeed> {
    assert(BOARD_KEYS.length > 0)
    assert(STATUSES.length > 0)

    return fc.record({
        project: fc.nat({ max: BOARD_KEYS.length - 1 }),
        status: fc.constantFrom(...STATUSES),
    })
}

async function project_order_check(): Promise<void> {
    const seeds = fc.array(issue_seed_arbitrary(), { maxLength: SEED_COUNT_MAX })
    const steps = fc.array(status_step_arbitrary(), { maxLength: STEP_COUNT_MAX })

    await fc.assert(fc.asyncProperty(seeds, steps, project_order_hold))
}

function project_order_expect(fixture: Fixture): void {
    assert(fixture.workspace.state.is_ready)
    assert(fixture.workspace.state.projects.length === BOARD_KEYS.length)

    const expected = section_keys_expected(fixture.tracker.snapshot_now())
    const sections = fixture.workspace.project_sections()
    const order = [...expected.active, ...expected.inactive]

    expect(sections.active.map((project) => project.key)).toStrictEqual(expected.active)
    expect(sections.inactive.map((project) => project.key)).toStrictEqual(expected.inactive)

    for (let index = 0; index < order.length; index += 1) {
        keyboard_run(fixture.workspace, { index: index + 1, kind: 'project' })
        flush()

        expect(fixture.workspace.state.project).toBe(order[index])
    }
}

async function project_order_hold(
    seeds: readonly IssueSeed[],
    steps: readonly StatusStep[],
): Promise<void> {
    assert(seeds.length <= SEED_COUNT_MAX)
    assert(steps.length <= STEP_COUNT_MAX)

    const fixture = await board_fixture(seeds)

    project_order_expect(fixture)

    for (let index = 0; index < steps.length; index += 1) {
        const step = steps[index]

        assert(step !== undefined)

        status_step_run(fixture, step)
        flush()
        project_order_expect(fixture)
    }

    fixture.workspace.stop()
}

async function reset_reload_check(): Promise<void> {
    const tracker = new TrackerDeaf(CLOCK, ACTOR)
    const workspace = createRoot(() => workspace_of(tracker, new RouterFake(ROUTE_ALL)))
    const project = tracker.project_create_at({ key: PROJECT, name: 'Web App' }, NOW_MS)

    assert(project.ok)
    assert(workspace.state.projects.length === 0)

    const settled = Promise.withResolvers<undefined>()

    globalThis.setTimeout(settled.resolve, 0)
    workspace.start()

    return reset_started(settled.promise, { tracker, workspace })
}

async function reset_finished(pending: Promise<undefined>, fixture: Fixture): Promise<void> {
    await pending

    assert(fixture.workspace.state.is_ready)
    assert(fixture.tracker.snapshot_now().issues.length === 1)

    const keys = fixture.workspace.state.issues.map((issue) => issue.key)

    expect(keys).toStrictEqual(['WEB-1'])

    fixture.workspace.stop()
}

async function reset_started(pending: Promise<undefined>, fixture: Fixture): Promise<void> {
    await pending

    assert(fixture.workspace.state.projects.length === 1)

    const created = fixture.tracker.issue_create_at(draft_of('Retry failed uploads'), ACTOR, NOW_MS)

    assert(created.ok)
    assert(created.value.number === 1)
    assert(fixture.workspace.state.issues.length === 0)

    const settled = Promise.withResolvers<undefined>()

    globalThis.setTimeout(settled.resolve, 0)
    fixture.workspace.tracker_reset()

    return reset_finished(settled.promise, fixture)
}

async function route_fixture(route: Route): Promise<RouteFixture> {
    assert(route.project === undefined || route.project.length > 0)

    const tracker = new TrackerFake(CLOCK, ACTOR)
    const web = tracker.project_create_at({ key: PROJECT, name: 'Web App' }, NOW_MS)
    const api = tracker.project_create_at({ key: PROJECT_API, name: 'Public API' }, NOW_MS)

    assert(web.ok)
    assert(api.ok)

    const router = new RouterFake(route)
    const workspace = createRoot(() => workspace_of(tracker, router))

    assert(workspace.state.project === route.project, 'the workspace starts on its route')

    workspace.start()
    await settle()

    assert(workspace.state.is_ready)

    return { router, workspace }
}

async function route_issue_all_check(): Promise<void> {
    const fixture = await route_fixture(ROUTE_ALL)
    const is_created = await fixture.workspace.issue_create(draft_in(PROJECT_API, TITLE_MOVED))

    flush()

    expect(is_created).toBe(true)
    expect(fixture.workspace.state.project).toBeUndefined()
    expect(fixture.router.entries()).toStrictEqual([ROUTE_ALL])

    fixture.workspace.stop()
}

async function route_issue_check(): Promise<void> {
    const fixture = await route_fixture({ project: PROJECT })
    const is_created = await fixture.workspace.issue_create(draft_in(PROJECT_API, TITLE_MOVED))

    flush()

    expect(is_created).toBe(true)
    expect(fixture.workspace.state.project).toBe(PROJECT_API)
    expect(fixture.router.entries()).toStrictEqual([{ project: PROJECT }, { project: PROJECT_API }])

    fixture.workspace.stop()
}

async function route_known_check(): Promise<void> {
    const fixture = await route_fixture({ project: PROJECT })

    expect(fixture.workspace.state.project).toBe(PROJECT)
    expect(fixture.router.entries()).toStrictEqual([{ project: PROJECT }])

    fixture.workspace.stop()
}

async function route_project_check(): Promise<void> {
    const fixture = await route_fixture(ROUTE_ALL)
    const is_created = await fixture.workspace.project_create({ key: 'OPS', name: 'Operations' })
    const project = project_key_from('OPS')

    flush()

    expect(is_created).toBe(true)
    expect(fixture.workspace.state.project).toBe(project)
    expect(fixture.router.entries()).toStrictEqual([ROUTE_ALL, { project }])

    fixture.workspace.stop()
}

async function route_project_delete_check(): Promise<void> {
    const tracker = new TrackerFake(CLOCK, ACTOR)
    const web = tracker.project_create_at({ key: PROJECT, name: 'Web App' }, NOW_MS)
    const api = tracker.project_create_at({ key: PROJECT_API, name: 'Public API' }, NOW_MS)
    const blocker = tracker.issue_create_at(draft_of(TITLE_LOST), ACTOR, NOW_MS)

    assert(web.ok)
    assert(api.ok)
    assert(blocker.ok)

    const blocked_by = [blocker.value.key]
    const draft = { ...draft_in(PROJECT_API, TITLE_KEPT), blocked_by }
    const kept = tracker.issue_create_at(draft, ACTOR, NOW_MS)
    const router = new RouterFake({ project: PROJECT })
    const workspace = createRoot(() => workspace_of(tracker, router))

    assert(kept.ok)

    workspace.start()
    await settle()
    workspace.issue_open(blocker.value.key)

    const is_deleted = await workspace.project_delete(PROJECT)

    flush()

    const issues = workspace.state.issues.map((issue) => [issue.key, issue.blocked_by])

    expect(is_deleted).toBe(true)
    expect(workspace.state.project).toBeUndefined()
    expect(workspace.state.issue_selected).toBeUndefined()
    expect(workspace.state.projects.map((project) => project.key)).toStrictEqual([PROJECT_API])
    expect(issues).toStrictEqual([[kept.value.key, []]])
    expect(router.entries()).toStrictEqual([ROUTE_ALL])

    const is_accepted = await workspace.project_delete(PROJECT)
    const remote = tracker.project_delete_at(PROJECT_API, ACTOR, NOW_MS)

    flush()

    expect(is_accepted).toBe(false)
    expect(workspace.state.toast).toBe('Project WEB does not exist.')
    expect(remote.ok).toBe(true)
    expect(workspace.state.projects).toStrictEqual([])
    expect(workspace.state.issues).toStrictEqual([])

    workspace.stop()
}

function route_step_arbitrary(): fc.Arbitrary<RouteStep> {
    assert(PROJECT !== PROJECT_API)
    assert(PROJECT_API !== PROJECT_GONE)

    const project = fc.constantFrom(undefined, PROJECT, PROJECT_API)

    return fc.oneof(
        fc.constant<RouteStep>({ kind: 'back' }),
        fc.constant<RouteStep>({ kind: 'forward' }),
        project.map((key): RouteStep => ({ kind: 'select', project: key })),
    )
}

async function route_step_check(): Promise<void> {
    const steps = fc.array(route_step_arbitrary(), { maxLength: STEP_COUNT_MAX })

    await fc.assert(fc.asyncProperty(steps, route_steps_hold))
}

function route_step_expect(fixture: RouteFixture, step: RouteStep): void {
    assert(fixture.workspace.state.is_ready)
    assert(step.kind.length > 0)

    const { project } = fixture.router.route()

    expect(fixture.workspace.state.project).toBe(project)
    expect(is_entry_repeated(fixture.router.entries())).toBe(false)

    if (step.kind === 'select') expect(project).toBe(step.project)
}

function route_step_run(fixture: RouteFixture, step: RouteStep): void {
    assert(fixture.workspace.state.is_ready)
    assert(step.kind.length > 0)

    switch (step.kind) {
        case 'back': {
            if (fixture.router.back()) fixture.workspace.route_restore()

            break
        }

        case 'forward': {
            if (fixture.router.forward()) fixture.workspace.route_restore()

            break
        }

        case 'select': {
            fixture.workspace.project_select(step.project)

            break
        }

        default: {
            unreachable(step)
        }
    }
}

async function route_steps_hold(steps: readonly RouteStep[]): Promise<void> {
    assert(steps.length <= STEP_COUNT_MAX)

    const fixture = await route_fixture(ROUTE_ALL)

    for (let index = 0; index < steps.length; index += 1) {
        const step = steps[index]

        assert(step !== undefined)

        route_step_run(fixture, step)
        flush()
        route_step_expect(fixture, step)
    }

    fixture.workspace.stop()
}

async function route_unknown_check(): Promise<void> {
    const fixture = await route_fixture({ project: PROJECT_GONE })

    expect(fixture.workspace.state.project).toBeUndefined()
    expect(fixture.router.entries()).toStrictEqual([ROUTE_ALL])

    fixture.workspace.project_select(PROJECT)
    flush()

    fixture.router.push({ project: PROJECT_GONE })

    fixture.workspace.route_restore()
    flush()

    expect(fixture.workspace.state.project).toBeUndefined()
    expect(fixture.router.entries()).toStrictEqual([ROUTE_ALL, { project: PROJECT }, ROUTE_ALL])

    fixture.workspace.stop()
}

async function group_default_check(): Promise<void> {
    const fixture = await fixture_ready()

    expect(fixture.workspace.state.groups_collapsed).not.toContain('in_progress')
    expect(fixture.workspace.state.groups_collapsed).toContain('todo')
    expect(fixture.workspace.issues_visible()).toHaveLength(0)

    const collapsed = fixture.workspace.group_toggle('todo')

    flush()

    expect(collapsed).not.toContain('todo')
    expect(fixture.workspace.state.groups_collapsed).toStrictEqual(collapsed)
    expect(fixture.workspace.issues_visible()).toHaveLength(fixture.workspace.state.issues.length)

    fixture.workspace.stop()
}

async function group_reveal_check(): Promise<void> {
    const fixture = await fixture_ready()
    const kept = issue_key_of(fixture, TITLE_KEPT)

    fixture.workspace.issue_open(kept)
    flush()

    expect(fixture.workspace.state.groups_collapsed).not.toContain('todo')
    expect(fixture.workspace.issues_visible().map((issue) => issue.key)).toContain(kept)

    fixture.workspace.stop()
}

async function issue_toggle_check(): Promise<void> {
    const fixture = await fixture_ready()
    const kept = issue_key_of(fixture, TITLE_KEPT)

    fixture.workspace.issue_toggle(kept)
    flush()

    expect(fixture.workspace.state.is_open).toBe(true)
    expect(fixture.workspace.state.issue_selected).toBe(kept)

    fixture.workspace.issue_toggle(kept)
    flush()

    expect(fixture.workspace.state.is_open).toBe(false)
    expect(fixture.workspace.state.issue_selected).toBe(kept)

    fixture.workspace.stop()
}

function section_keys_expected(snapshot: Snapshot): SectionKeys {
    assert(snapshot.projects.length <= PROJECT_COUNT_MAX)
    assert(snapshot.issues.length <= ISSUE_COUNT_MAX)

    const issues_open = snapshot.issues.filter((issue) => !STATUSES_CLOSED.includes(issue.status))
    const keys_open = new Set(issues_open.map((issue) => issue.project))
    const keys = snapshot.projects.map((project) => project.key)

    return {
        active: keys.filter((key) => keys_open.has(key)),
        inactive: keys.filter((key) => !keys_open.has(key)),
    }
}

function seed_create(tracker: TrackerFake, seed: IssueSeed): void {
    assert(seed.project < BOARD_KEYS.length)
    assert(STATUSES.includes(seed.status))

    const project = BOARD_KEYS[seed.project]

    assert(project !== undefined)

    const draft: IssueDraft = { ...draft_in(project, TITLE_KEPT), status: seed.status }
    const created = tracker.issue_create_at(draft, ACTOR, NOW_MS)

    assert(created.ok)
}

async function settle(): Promise<void> {
    const settled = Promise.withResolvers<undefined>()

    globalThis.setTimeout(settled.resolve, 0)

    return settled.promise
}

function status_step_arbitrary(): fc.Arbitrary<StatusStep> {
    assert(STATUSES.length > STATUSES_CLOSED.length)
    assert(STATUSES_CLOSED.every((status) => STATUSES.includes(status)))

    return fc.record({
        is_remote: fc.boolean(),
        issue: fc.nat({ max: SEED_COUNT_MAX - 1 }),
        status: fc.constantFrom(...STATUSES),
    })
}

function status_step_run(fixture: Fixture, step: StatusStep): void {
    assert(fixture.workspace.state.is_ready)
    assert(STATUSES.includes(step.status))

    const { issues } = fixture.workspace.state

    if (issues.length === 0) return

    const issue = issues[step.issue % issues.length]

    assert(issue !== undefined)

    const change: IssueChange = { field: 'status', value: step.status }

    if (!step.is_remote) {
        fixture.workspace.issue_change(issue.key, change)

        return
    }

    const changed = fixture.tracker.issue_change_at(issue.key, change, ACTOR, NOW_MS)

    assert(changed.ok)
}

function workspace_of(tracker: TrackerFake, router: RouterFake): Workspace {
    assert(router.entries().length > 0)
    assert(GROUPS_COLLAPSED_DEFAULT.length > 0)

    return new Workspace(tracker, router, NOW_MS, GROUPS_COLLAPSED_DEFAULT)
}
