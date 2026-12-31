import fc from 'fast-check'
import { createRoot, flush } from 'solid-js'
import { describe, expect, test } from 'vitest'

import { actor_from } from '../domain/issue'
import { project_key_from } from '../domain/issue_key'
import { label_name_from } from '../domain/text_rules'
import { assert, unreachable } from '../lib/assert'
import { TrackerFake } from '../tracker/tracker_fake'
import { picker_choose } from './actions'
import { GROUPS_COLLAPSED_DEFAULT } from './groups_collapsed'
import { route_of } from './router'
import { RouterFake } from './router_fake'
import { Workspace } from './workspace'
import type { Issue, IssueKey, LabelName, ProjectKey } from '../domain/issue'
import type { IssueDraft } from '../tracker/tracker'
import type { Clock } from '../tracker/tracker_fake'
import type { PaletteAction } from './picker_options'
import type { Route } from './router'


interface Fixture {
    readonly keys: readonly IssueKey[]
    readonly router: RouterFake
    readonly tracker: TrackerFake
    readonly workspace: Workspace
}

interface IssueSeed {
    readonly labels: readonly LabelName[]
    readonly project: ProjectKey
}

type Step =
    | {
        readonly kind: 'back'
    }
    | {
        readonly kind: 'forward'
    }
    | {
        readonly kind: 'label'
        readonly label: LabelName | undefined
    }
    | {
        readonly kind: 'project'
        readonly project: ProjectKey | undefined
    }


const ACTOR = actor_from('you')
const CLOCK: Clock = Object.freeze({ now_ms: Date.now })
const LABEL_FRESH = label_name_from('fresh')
const LABEL_GONE = label_name_from('gone')
const LABEL_PARSER = label_name_from('parser')
const LABEL_UI = label_name_from('ui')
const LABELS_SORTED = Object.freeze([LABEL_FRESH, LABEL_PARSER, LABEL_UI])
const NOW_MS = 1_795_975_200_000
const PROJECT_API = project_key_from('API')
const PROJECT_GONE = project_key_from('GONE')
const PROJECT_WEB = project_key_from('WEB')
const ROUTE_ALL: Route = Object.freeze({ project: undefined })
const STEP_COUNT_MAX = 24

const ACTIONS: readonly PaletteAction[] = Object.freeze([
    'create',
    'help',
    'label',
    'label_delete',
    'project',
    'project_delete',
])

const SEEDS: readonly IssueSeed[] = Object.freeze([
    { labels: [LABEL_PARSER], project: PROJECT_WEB },
    { labels: [LABEL_PARSER, LABEL_UI], project: PROJECT_WEB },
    { labels: [], project: PROJECT_WEB },
    { labels: [LABEL_PARSER], project: PROJECT_API },
])


describe('the workspace labels', () => {
    test('opens the label its route names within the project', route_known_check)
    test('drops a route to a label that does not exist', route_unknown_check)
    test('shows the issues its project and label pick, in step with the route', route_step_check)
    test('clears the text filter and closes the panel when it opens a label', select_reset_check)
})

describe('the label sections', () => {
    test('follow the project and the issues still open in it', sections_follow_check)
    test('list a new label until every issue with it is closed', sections_fresh_check)
})

describe('the text filter', () => {
    test('hides the issues with a label behind a dash', filter_exclude_check)
    test('hands the selection on when an issue gains a hidden label', filter_neighbor_check)
})

describe('the palette', () => {
    test('closes and opens the dialog of the action it runs', palette_action_check)
    test('closes and opens the label it goes to', palette_label_check)
})

describe('a new issue', () => {
    test('keeps the label it carries open', created_labeled_check)
    test('leaves the label it does not carry', created_plain_check)
})

describe('a label from another client', () => {
    test('joins the labels this client lists and opens', create_remote_check)
})

describe('a label that goes away', () => {
    test('takes the route with it when this client deletes it', delete_local_check)
    test('takes the route with it when another client deletes it', delete_remote_check)
    test('leaves the route alone when another label is open', delete_other_check)
    test('hands the selection to a neighbor when an issue loses it', selection_neighbor_check)
})


async function create_remote_check(): Promise<void> {
    const fixture = await fixture_ready(ROUTE_ALL)
    const created = fixture.tracker.label_create_at(LABEL_FRESH)

    flush()

    const names = fixture.workspace.state.labels.map((label) => label.name)

    expect(created.ok).toBe(true)
    expect(names).toStrictEqual([LABEL_PARSER, LABEL_UI, LABEL_FRESH])

    fixture.workspace.label_select(LABEL_FRESH)
    flush()

    expect(fixture.workspace.state.label).toBe(LABEL_FRESH)
    expect(listed_keys(fixture)).toStrictEqual([])

    fixture.workspace.stop()
}

async function created_labeled_check(): Promise<void> {
    const route = { label: LABEL_PARSER, project: PROJECT_WEB }
    const fixture = await fixture_ready(route)
    const draft = draft_of({ labels: [LABEL_PARSER], project: PROJECT_API })
    const is_created = await fixture.workspace.issue_create(draft)

    flush()

    expect(is_created).toBe(true)
    expect(fixture.workspace.state.label).toBe(LABEL_PARSER)
    expect(fixture.workspace.state.project).toBe(PROJECT_API)
    expect(fixture.router.entries()).toStrictEqual([route, { ...route, project: PROJECT_API }])

    fixture.workspace.stop()
}

async function created_plain_check(): Promise<void> {
    const route = { label: LABEL_PARSER, project: undefined }
    const fixture = await fixture_ready(route)
    const draft = draft_of({ labels: [LABEL_UI], project: PROJECT_API })
    const is_created = await fixture.workspace.issue_create(draft)

    flush()

    const selected = fixture.workspace.state.issue_selected

    expect(is_created).toBe(true)
    expect(fixture.workspace.state.label).toBeUndefined()
    expect(listed_keys(fixture)).toContain(selected)
    expect(fixture.router.entries()).toStrictEqual([route, ROUTE_ALL])

    fixture.workspace.stop()
}

async function delete_local_check(): Promise<void> {
    const fixture = await fixture_ready({ label: LABEL_PARSER, project: PROJECT_WEB })

    fixture.workspace.dialog_open('label_delete')
    flush()

    const is_deleted = await fixture.workspace.label_delete(LABEL_PARSER)

    flush()

    expect(is_deleted).toBe(true)
    expect(fixture.workspace.state.dialog).toBeUndefined()
    expect(fixture.workspace.state.label).toBeUndefined()
    expect(fixture.workspace.state.labels.map((label) => label.name)).toStrictEqual([LABEL_UI])
    expect(labels_carried(fixture)).toStrictEqual([[], [LABEL_UI], [], []])
    expect(fixture.router.entries()).toStrictEqual([{ project: PROJECT_WEB }])

    const is_accepted = await fixture.workspace.label_delete(LABEL_PARSER)

    flush()

    expect(is_accepted).toBe(false)
    expect(fixture.workspace.state.toast).toBe('Label parser does not exist.')

    fixture.workspace.stop()
}

async function delete_other_check(): Promise<void> {
    const route = { label: LABEL_PARSER, project: PROJECT_WEB }
    const fixture = await fixture_ready(route)
    const deleted = fixture.tracker.label_delete_at(LABEL_UI, ACTOR, NOW_MS)

    flush()

    expect(deleted.ok).toBe(true)
    expect(fixture.workspace.state.label).toBe(LABEL_PARSER)
    expect(fixture.workspace.state.labels.map((label) => label.name)).toStrictEqual([LABEL_PARSER])
    expect(fixture.router.entries()).toStrictEqual([route])

    fixture.workspace.stop()
}

async function delete_remote_check(): Promise<void> {
    const fixture = await fixture_ready({ label: LABEL_PARSER, project: PROJECT_WEB })
    const deleted = fixture.tracker.label_delete_at(LABEL_PARSER, ACTOR, NOW_MS)

    flush()

    expect(deleted.ok).toBe(true)
    expect(fixture.workspace.state.label).toBeUndefined()
    expect(fixture.workspace.state.project).toBe(PROJECT_WEB)
    expect(fixture.router.entries()).toStrictEqual([{ project: PROJECT_WEB }])
    expect(listed_keys(fixture)).toHaveLength(3)

    fixture.workspace.stop()
}

function draft_of(seed: IssueSeed): IssueDraft {
    assert(seed.project.length > 0)
    assert(seed.labels.every((label) => label.length > 0))

    return {
        blocked_by: [],
        description: '',
        estimate_minutes: undefined,
        labels: seed.labels,
        parent: undefined,
        priority: 'none',
        project: seed.project,
        status: 'in_progress',
        title: 'Retry failed uploads',
    }
}

async function filter_exclude_check(): Promise<void> {
    const fixture = await fixture_ready(ROUTE_ALL)
    const { issues } = fixture.workspace.state
    const others = issues.filter((issue) => !issue.labels.includes(LABEL_UI))

    fixture.workspace.filter_set('-ui')
    flush()

    expect(new Set(listed_keys(fixture))).toStrictEqual(new Set(others.map((issue) => issue.key)))

    fixture.workspace.filter_set('-ui -parser')
    flush()

    const plain = issues.filter((issue) => issue.labels.length === 0)

    expect(listed_keys(fixture)).toStrictEqual(plain.map((issue) => issue.key))
    expect(plain).toHaveLength(1)

    fixture.workspace.filter_set('')
    flush()

    expect(new Set(listed_keys(fixture))).toStrictEqual(new Set(fixture.keys))

    fixture.workspace.stop()
}

async function filter_neighbor_check(): Promise<void> {
    const fixture = await fixture_ready({ project: PROJECT_WEB })

    fixture.workspace.filter_set('-ui')
    flush()

    const [selected, neighbor] = listed_keys(fixture)

    assert(selected !== undefined)

    fixture.workspace.issue_select(selected)
    flush()
    fixture.workspace.issue_change(selected, { field: 'labels', value: [LABEL_UI] })
    flush()

    expect(listed_keys(fixture)).toStrictEqual([neighbor])
    expect(fixture.workspace.state.issue_selected).toBe(neighbor)

    fixture.workspace.stop()
}

async function fixture_ready(route: Route): Promise<Fixture> {
    assert(route.project === undefined || route.project.length > 0)

    const tracker = new TrackerFake(CLOCK, ACTOR)

    assert(tracker.project_create_at({ key: PROJECT_WEB, name: 'Web App' }, NOW_MS).ok)
    assert(tracker.project_create_at({ key: PROJECT_API, name: 'Public API' }, NOW_MS).ok)
    assert(tracker.label_create_at(LABEL_PARSER).ok)
    assert(tracker.label_create_at(LABEL_UI).ok)

    const keys = SEEDS.map((seed) => issue_seed(tracker, seed))
    const router = new RouterFake(route)
    const workspace = createRoot(() => workspace_of(tracker, router))

    assert(workspace.state.label === route.label, 'the workspace starts on its route')

    workspace.start()
    await settle()

    assert(workspace.state.is_ready)

    return { keys, router, tracker, workspace }
}

function is_entry_repeated(entries: readonly Route[]): boolean {
    assert(entries.length > 0)
    assert(entries.length <= STEP_COUNT_MAX + 1)

    const texts = entries.map((entry) => `${entry.project ?? ''} ${entry.label ?? ''}`)

    return texts.some((text, index) => text === texts[index - 1])
}

function is_issue_picked(issue: Issue, route: Route): boolean {
    assert(issue.key.length > 0)
    assert(route.project === undefined || route.project.length > 0)

    const is_labeled = route.label === undefined || issue.labels.includes(route.label)
    const is_placed = route.project === undefined || issue.project === route.project

    return is_labeled && is_placed
}

function issue_seed(tracker: TrackerFake, seed: IssueSeed): IssueKey {
    assert(seed.project.length > 0)

    const created = tracker.issue_create_at(draft_of(seed), ACTOR, NOW_MS)

    assert(created.ok)

    return created.value.key
}

function labels_carried(fixture: Fixture): readonly (readonly LabelName[])[] {
    assert(fixture.workspace.state.is_ready)
    assert(fixture.keys.length === SEEDS.length)

    const { issues } = fixture.workspace.state

    return fixture.keys.map((key) => issues.find((issue) => issue.key === key)?.labels ?? [])
}

function listed_keys(fixture: Fixture): readonly IssueKey[] {
    assert(fixture.workspace.state.is_ready)
    assert(fixture.keys.length === SEEDS.length)

    return fixture.workspace.groups().flatMap((group) => group.issues.map((issue) => issue.key))
}

async function palette_action_check(): Promise<void> {
    const fixture = await fixture_ready({ label: LABEL_PARSER, project: PROJECT_WEB })

    for (let index = 0; index < ACTIONS.length; index += 1) {
        const action = ACTIONS[index]

        assert(action !== undefined)

        fixture.workspace.picker_open({ anchor: undefined, issue: undefined, kind: 'palette' })
        flush()
        picker_choose(fixture.workspace, { action, kind: 'action' })
        flush()

        expect(fixture.workspace.state.picker).toBeUndefined()
        expect(fixture.workspace.state.dialog).toBe(action)

        fixture.workspace.dialog_close()
        flush()
    }

    fixture.workspace.stop()
}

async function palette_label_check(): Promise<void> {
    const fixture = await fixture_ready({ project: PROJECT_WEB })

    fixture.workspace.picker_open({ anchor: undefined, issue: undefined, kind: 'palette' })
    flush()
    picker_choose(fixture.workspace, { kind: 'label_open', name: LABEL_UI })
    flush()

    expect(fixture.workspace.state.picker).toBeUndefined()
    expect(fixture.workspace.state.label).toBe(LABEL_UI)
    expect(fixture.workspace.state.project).toBe(PROJECT_WEB)

    fixture.workspace.stop()
}

async function route_known_check(): Promise<void> {
    const route = { label: LABEL_PARSER, project: PROJECT_WEB }
    const fixture = await fixture_ready(route)
    const [first, second] = fixture.keys

    expect(fixture.workspace.state.label).toBe(LABEL_PARSER)
    expect(fixture.workspace.state.project).toBe(PROJECT_WEB)
    expect(new Set(listed_keys(fixture))).toStrictEqual(new Set([first, second]))
    expect(fixture.router.entries()).toStrictEqual([route])

    fixture.workspace.stop()
}

async function route_step_check(): Promise<void> {
    const steps = fc.array(step_arbitrary(), { maxLength: STEP_COUNT_MAX })

    await fc.assert(fc.asyncProperty(steps, route_steps_hold))
}

async function route_steps_hold(steps: readonly Step[]): Promise<void> {
    assert(steps.length <= STEP_COUNT_MAX)

    const fixture = await fixture_ready(ROUTE_ALL)

    for (let index = 0; index < steps.length; index += 1) {
        const step = steps[index]

        assert(step !== undefined)

        const expected = step_route(fixture, step)

        step_run(fixture, step)
        flush()
        step_expect(fixture, expected)
    }

    fixture.workspace.stop()
}

async function route_unknown_check(): Promise<void> {
    const fixture = await fixture_ready({ label: LABEL_GONE, project: PROJECT_WEB })

    expect(fixture.workspace.state.label).toBeUndefined()
    expect(fixture.workspace.state.project).toBe(PROJECT_WEB)
    expect(fixture.router.entries()).toStrictEqual([{ project: PROJECT_WEB }])

    fixture.workspace.label_select(LABEL_UI)
    flush()

    fixture.router.push({ label: LABEL_GONE, project: PROJECT_API })
    fixture.workspace.route_restore()
    flush()

    expect(fixture.workspace.state.label).toBeUndefined()
    expect(fixture.workspace.state.project).toBe(PROJECT_API)
    expect(fixture.router.route()).toStrictEqual({ project: PROJECT_API })

    fixture.workspace.stop()
}

async function sections_follow_check(): Promise<void> {
    const fixture = await fixture_ready(ROUTE_ALL)
    const [, second] = fixture.keys

    assert(second !== undefined)

    expect(sections_names(fixture)).toStrictEqual([[LABEL_PARSER, LABEL_UI], []])

    fixture.workspace.project_select(PROJECT_API)
    flush()

    expect(sections_names(fixture)).toStrictEqual([[LABEL_PARSER], [LABEL_UI]])

    fixture.workspace.project_select(PROJECT_WEB)
    fixture.workspace.issue_change(second, { field: 'status', value: 'done' })
    flush()

    expect(sections_names(fixture)).toStrictEqual([[LABEL_PARSER], [LABEL_UI]])

    fixture.workspace.stop()
}

async function sections_fresh_check(): Promise<void> {
    const fixture = await fixture_ready(ROUTE_ALL)
    const third = fixture.keys.at(2)

    assert(third !== undefined)

    const created = await fixture.workspace.label_create(LABEL_FRESH)

    flush()

    expect(created).toBe(LABEL_FRESH)
    expect(sections_names(fixture)).toStrictEqual([LABELS_SORTED, []])

    fixture.workspace.issue_change(third, { field: 'labels', value: [LABEL_FRESH] })
    flush()

    expect(sections_names(fixture)).toStrictEqual([LABELS_SORTED, []])

    fixture.workspace.issue_change(third, { field: 'status', value: 'done' })
    flush()

    expect(sections_names(fixture)).toStrictEqual([[LABEL_PARSER, LABEL_UI], [LABEL_FRESH]])

    fixture.workspace.stop()
}

function sections_names(fixture: Fixture): readonly (readonly LabelName[])[] {
    assert(fixture.workspace.state.is_ready)
    assert(fixture.keys.length === SEEDS.length)

    const { active, inactive } = fixture.workspace.label_sections()

    return [active, inactive].map((labels) => labels.map((label) => label.name))
}

async function select_reset_check(): Promise<void> {
    const fixture = await fixture_ready(ROUTE_ALL)
    const [first] = fixture.keys

    assert(first !== undefined)

    fixture.workspace.filter_set('retry')
    fixture.workspace.issue_open(first)
    flush()
    fixture.workspace.label_select(LABEL_UI)
    flush()

    expect(fixture.workspace.state.filter).toBe('')
    expect(fixture.workspace.state.is_open).toBe(false)
    expect(fixture.workspace.state.detail).toBeUndefined()

    fixture.workspace.stop()
}

async function selection_neighbor_check(): Promise<void> {
    const fixture = await fixture_ready({ label: LABEL_PARSER, project: PROJECT_WEB })
    const [selected, neighbor] = fixture.workspace.issues_visible().map((issue) => issue.key)

    assert(selected !== undefined)

    fixture.workspace.issue_select(selected)
    flush()
    fixture.workspace.issue_change(selected, { field: 'labels', value: [] })
    flush()

    expect(listed_keys(fixture)).toStrictEqual([neighbor])
    expect(fixture.workspace.state.issue_selected).toBe(neighbor)

    fixture.workspace.stop()
}

async function settle(): Promise<void> {
    const settled = Promise.withResolvers<undefined>()

    globalThis.setTimeout(settled.resolve, 0)

    return settled.promise
}

function step_arbitrary(): fc.Arbitrary<Step> {
    assert(PROJECT_API !== PROJECT_WEB)
    assert(LABEL_PARSER !== LABEL_UI)

    const label = fc.constantFrom(undefined, LABEL_PARSER, LABEL_UI)
    const project = fc.constantFrom(undefined, PROJECT_API, PROJECT_WEB)

    return fc.oneof(
        fc.constant<Step>({ kind: 'back' }),
        fc.constant<Step>({ kind: 'forward' }),
        label.map((name): Step => ({ kind: 'label', label: name })),
        project.map((key): Step => ({ kind: 'project', project: key })),
    )
}

function step_expect(fixture: Fixture, expected: Route | undefined): void {
    assert(fixture.workspace.state.is_ready)
    assert(expected?.project !== PROJECT_GONE)

    const route = fixture.router.route()
    const { issues } = fixture.tracker.snapshot_now()
    const picked = issues.filter((issue) => is_issue_picked(issue, route))
    const listed = listed_keys(fixture)

    expect(route).toStrictEqual(expected ?? route)
    expect(fixture.workspace.state.label).toBe(route.label)
    expect(fixture.workspace.state.project).toBe(route.project)
    expect(listed).toHaveLength(picked.length)
    expect(new Set(listed)).toStrictEqual(new Set(picked.map((issue) => issue.key)))
    expect(is_entry_repeated(fixture.router.entries())).toBe(false)
}

function step_route(fixture: Fixture, step: Step): Route | undefined {
    assert(fixture.workspace.state.is_ready)
    assert(step.kind.length > 0)

    if (step.kind === 'label') return route_of(fixture.router.route().project, step.label)
    if (step.kind === 'project') return route_of(step.project, undefined)

    return undefined
}

function step_run(fixture: Fixture, step: Step): void {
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

        case 'label': {
            fixture.workspace.label_select(step.label)

            break
        }

        case 'project': {
            fixture.workspace.project_select(step.project)

            break
        }

        default: {
            unreachable(step)
        }
    }
}

function workspace_of(tracker: TrackerFake, router: RouterFake): Workspace {
    assert(router.entries().length > 0)
    assert(GROUPS_COLLAPSED_DEFAULT.length > 0)

    return new Workspace(tracker, router, NOW_MS, GROUPS_COLLAPSED_DEFAULT)
}
