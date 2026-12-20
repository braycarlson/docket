import { PRIORITIES, STATUSES } from '../../src/domain/issue'
import { issue_key_format, project_key_from } from '../../src/domain/issue_key'
import {
    ISSUE_BLOCKER_COUNT_MAX,
    ISSUE_COUNT_MAX,
    LABEL_COUNT_MAX,
    PROJECT_COUNT_MAX,
} from '../../src/domain/limits'
import { label_name_from } from '../../src/domain/text_rules'
import { assert, unreachable } from '../../src/lib/assert'
import type { IssueKey, LabelName, ProjectKey } from '../../src/domain/issue'
import type {
    IssueChange,
    IssueDraft,
    Snapshot,
    Tracker,
    TrackerResult,
} from '../../src/tracker/tracker'
import type { Random } from './random'


interface Choices<Item> {
    readonly invalid: readonly Item[]
    readonly valid: readonly Item[]
}

export type Operation =
    | {
        readonly body: string
        readonly key: IssueKey
        readonly kind: 'comment_add'
    }
    | {
        readonly change: IssueChange
        readonly key: IssueKey
        readonly kind: 'issue_change'
    }
    | {
        readonly draft: IssueDraft
        readonly kind: 'issue_create'
    }
    | {
        readonly key: IssueKey
        readonly kind: 'issue_delete' | 'issue_detail'
    }
    | {
        readonly key: ProjectKey
        readonly kind: 'project_delete'
    }
    | {
        readonly key: ProjectKey
        readonly kind: 'project_rename'
        readonly name: string
    }
    | {
        readonly key: string
        readonly kind: 'project_create'
        readonly name: string
    }
    | {
        readonly kind: 'label_create'
        readonly name: string
    }
    | {
        readonly kind: 'label_delete'
        readonly name: LabelName
    }


const ISSUE_NUMBER_MISSING = 999
const PROJECT_DELETE_ODDS = 64
const WIRE_LIST_COUNT_MAX = 64

export const BROKEN = 'Half of a pair \u{D83D} here'

const CHANGE_FIELDS = Object.freeze([
    'blocked_by',
    'description',
    'estimate_minutes',
    'labels',
    'parent',
    'priority',
    'status',
    'title',
] as const)

const BODIES: Choices<string> = Object.freeze({
    invalid: ['', 'Let me know.'],
    valid: ['Reproduced on the second tab.', 'Fixed it.'],
})

const DESCRIPTIONS: Choices<string> = Object.freeze({
    invalid: ['## Steps', 'Use **bold**'],
    valid: ['', 'Steps are below.', 'Two\nlines.'],
})

const ESTIMATES: Choices<number> = Object.freeze({
    invalid: [7.5, 60_015],
    valid: [15, 90, 600],
})

const LABEL_TEXTS: Choices<string> = Object.freeze({
    invalid: ['Bug', 'x'],
    valid: ['bug', 'ux', 'security', 'performance'],
})

const PROJECT_KEYS: Choices<string> = Object.freeze({
    invalid: ['web', 'TOOLONG'],
    valid: ['WEB', 'API', 'OPS'],
})

const PROJECT_NAMES: Choices<string> = Object.freeze({
    invalid: [''],
    valid: ['Web App', 'Billing API', 'Operations'],
})

const CATALOG_KINDS = Object.freeze([
    'label_create',
    'label_delete',
    'project_create',
    'project_rename',
] as const)

const ISSUE_KINDS = Object.freeze([
    'comment_add',
    'comment_add',
    'issue_change',
    'issue_change',
    'issue_change',
    'issue_create',
    'issue_create',
    'issue_delete',
    'issue_detail',
] as const)

type CatalogKind = typeof CATALOG_KINDS[number]

type IssueKind = typeof ISSUE_KINDS[number]

const TITLES: Choices<string> = Object.freeze({
    invalid: ['', 'Ends.', 'Delve into caching'],
    valid: ['Retry failed uploads', 'Cache the avatar', 'Fix the parser'],
})


export const OPERATION_KINDS: readonly Operation['kind'][] = Object.freeze([
    'comment_add',
    'issue_change',
    'issue_create',
    'issue_delete',
    'issue_detail',
    'label_create',
    'label_delete',
    'project_create',
    'project_delete',
    'project_rename',
])

export function key_missing(): IssueKey {
    const key = issue_key_format(project_key_from('WEB'), ISSUE_NUMBER_MISSING)

    assert(key.length > 0)
    assert(key.startsWith('WEB-'))

    return key
}

export async function operation_apply(
    tracker: Tracker,
    operation: Operation,
): Promise<TrackerResult<unknown>> {
    assert(operation.kind.length > 0)
    assert(typeof tracker.snapshot === 'function')

    if (is_catalog(operation)) return catalog_apply(tracker, operation)

    switch (operation.kind) {
        case 'comment_add': {
            return tracker.comment_add(operation.key, operation.body)
        }

        case 'issue_change': {
            return tracker.issue_change(operation.key, operation.change)
        }

        case 'issue_create': {
            return tracker.issue_create(operation.draft)
        }

        case 'issue_delete': {
            return tracker.issue_delete(operation.key)
        }

        case 'issue_detail': {
            return tracker.issue_detail(operation.key)
        }

        case 'project_delete': {
            return tracker.project_delete(operation.key)
        }

        default: {
            return unreachable(operation)
        }
    }
}

export function operation_random(random: Random, snapshot: Snapshot): Operation {
    assert(snapshot.sequence >= 0)
    assert(snapshot.issues.length <= ISSUE_COUNT_MAX)

    if (random.one_in(PROJECT_DELETE_ODDS)) {
        return { key: project_delete_key(random, snapshot), kind: 'project_delete' }
    }

    if (random.one_in(4)) return operation_catalog(random, snapshot, random.pick(CATALOG_KINDS))

    if (snapshot.issues.length === 0) {
        return { draft: draft_random(random, snapshot), kind: 'issue_create' }
    }

    return operation_issue(random, snapshot, random.pick(ISSUE_KINDS))
}

export function script_operations(): readonly Operation[] {
    const web = project_key_from('WEB')
    const api = project_key_from('API')
    const first = issue_key_format(web, 1)
    const second = issue_key_format(web, 2)
    const third = issue_key_format(web, 3)
    const bug = label_name_from('bug')
    const draft = draft_plain(web)
    const kind = 'issue_create'

    assert(first !== second)
    assert(second !== third)

    return [
        { key: 'WEB', kind: 'project_create', name: 'Web App' },
        { key: 'web', kind: 'project_create', name: 'Lower' },
        { key: 'API', kind: 'project_create', name: '' },
        { key: 'API', kind: 'project_create', name: 'Billing API' },
        { key: 'WEB', kind: 'project_create', name: 'Again' },
        { kind: 'label_create', name: 'bug' },
        { kind: 'label_create', name: 'ux' },
        { kind: 'label_create', name: 'Bug' },
        { kind: 'label_create', name: 'bug' },
        { draft, kind: 'issue_create' },
        { draft: { ...draft, project: api, title: 'Ends.' }, kind: 'issue_create' },
        { draft: { ...draft, estimate_minutes: 90, labels: [bug], parent: first }, kind },
        { draft: { ...draft, blocked_by: [second], title: 'Fix the parser' }, kind },
        { change: { field: 'blocked_by', value: [third] }, key: first, kind: 'issue_change' },
        { change: { field: 'blocked_by', value: [first] }, key: second, kind: 'issue_change' },
        { body: 'Reproduced on the second tab.', key: first, kind: 'comment_add' },
        { body: '', key: first, kind: 'comment_add' },
        { body: 'Let me know.', key: first, kind: 'comment_add' },
        { change: { field: 'status', value: 'done' }, key: second, kind: 'issue_change' },
        { change: { field: 'status', value: 'done' }, key: second, kind: 'issue_change' },
        { key: first, kind: 'issue_detail' },
        { key: key_missing(), kind: 'issue_detail' },
        { kind: 'label_delete', name: bug },
        { kind: 'label_delete', name: bug },
        { key: api, kind: 'project_rename', name: 'Billing' },
        { key: api, kind: 'project_rename', name: '' },
        { key: third, kind: 'issue_delete' },
        { key: third, kind: 'issue_delete' },
        { draft: { ...draft, title: BROKEN }, kind: 'issue_create' },
        { body: BROKEN, key: first, kind: 'comment_add' },
        { draft: { ...draft, blocked_by: [first], project: api }, kind },
        { key: web, kind: 'project_delete' },
        { key: web, kind: 'project_delete' },
        { key: web, kind: 'project_create', name: 'Web App' },
        { draft, kind },
    ]
}

async function catalog_apply(
    tracker: Tracker,
    operation: Operation & { readonly kind: CatalogKind },
): Promise<TrackerResult<unknown>> {
    assert(operation.kind.length > 0)
    assert(typeof tracker.label_create === 'function')

    switch (operation.kind) {
        case 'label_create': {
            return tracker.label_create(operation.name)
        }

        case 'label_delete': {
            return tracker.label_delete(operation.name)
        }

        case 'project_create': {
            return tracker.project_create({ key: operation.key, name: operation.name })
        }

        case 'project_rename': {
            return tracker.project_rename(operation.key, operation.name)
        }

        default: {
            return unreachable(operation)
        }
    }
}

function change_random(random: Random, snapshot: Snapshot): IssueChange {
    assert(snapshot.issues.length > 0)
    assert(snapshot.labels.length <= LABEL_COUNT_MAX)

    const field = random.pick(CHANGE_FIELDS)

    switch (field) {
        case 'blocked_by': {
            return { field, value: keys_random(random, issue_keys(snapshot)) }
        }

        case 'description': {
            return { field, value: mostly(random, DESCRIPTIONS) }
        }

        case 'estimate_minutes': {
            return { field, value: estimate_random(random) }
        }

        case 'labels': {
            return { field, value: names_random(random, snapshot) }
        }

        case 'parent': {
            return { field, value: parent_random(random, issue_keys(snapshot)) }
        }

        case 'priority': {
            return { field, value: random.pick(PRIORITIES) }
        }

        case 'status': {
            return { field, value: random.pick(STATUSES) }
        }

        case 'title': {
            return { field, value: mostly(random, TITLES) }
        }

        default: {
            return unreachable(field)
        }
    }
}

function detail_key(random: Random, keys: readonly IssueKey[]): IssueKey {
    assert(keys.length > 0)
    assert(keys.length <= ISSUE_COUNT_MAX)

    if (random.one_in(4)) return key_missing()

    return random.pick(keys)
}

function draft_plain(project: ProjectKey): IssueDraft {
    assert(project.length > 0)
    assert(TITLES.valid.length > 0)

    return {
        blocked_by: [],
        description: '',
        estimate_minutes: undefined,
        labels: [],
        parent: undefined,
        priority: 'none',
        project,
        status: 'todo',
        title: 'Retry failed uploads',
    }
}

function draft_random(random: Random, snapshot: Snapshot): IssueDraft {
    assert(snapshot.issues.length <= ISSUE_COUNT_MAX)
    assert(snapshot.projects.length <= PROJECT_COUNT_MAX)

    const keys = issue_keys(snapshot)

    return {
        blocked_by: keys_random(random, keys),
        description: mostly(random, DESCRIPTIONS),
        estimate_minutes: estimate_random(random),
        labels: names_random(random, snapshot),
        parent: parent_random(random, keys),
        priority: random.pick(PRIORITIES),
        project: project_random(random, snapshot),
        status: random.pick(STATUSES),
        title: mostly(random, TITLES),
    }
}

function estimate_random(random: Random): number | undefined {
    assert(ESTIMATES.valid.length > 0)
    assert(ESTIMATES.valid.every((minutes) => minutes > 0))

    if (random.one_in(3)) return undefined

    return mostly(random, ESTIMATES)
}

function is_catalog(operation: Operation): operation is Operation & { readonly kind: CatalogKind } {
    assert(operation.kind.length > 0)
    assert(operation.kind.includes('_'))

    return CATALOG_KINDS.some((kind) => kind === operation.kind)
}

function issue_keys(snapshot: Snapshot): readonly IssueKey[] {
    assert(snapshot.issues.length <= ISSUE_COUNT_MAX)
    assert(snapshot.sequence >= 0)

    return snapshot.issues.map((issue) => issue.key)
}

function key_random(random: Random, keys: readonly IssueKey[]): IssueKey {
    assert(keys.length > 0)
    assert(keys.length <= ISSUE_COUNT_MAX)

    if (random.one_in(16)) return key_missing()

    return random.pick(keys)
}

function keys_random(random: Random, keys: readonly IssueKey[]): readonly IssueKey[] {
    assert(keys.length <= ISSUE_COUNT_MAX)
    assert(keys.every((key) => key.length > 0))

    if (keys.length === 0) return []

    const pick = key_random.bind(undefined, random, keys)

    if (random.one_in(32)) return Array.from({ length: WIRE_LIST_COUNT_MAX + 6 }, pick)
    if (random.one_in(16)) return Array.from({ length: ISSUE_BLOCKER_COUNT_MAX + 1 }, pick)

    return Array.from({ length: random.below(3) }, pick)
}

function label_names(snapshot: Snapshot): readonly LabelName[] {
    assert(snapshot.labels.length <= LABEL_COUNT_MAX)
    assert(snapshot.sequence >= 0)

    return snapshot.labels.map((label) => label.name)
}

function label_random(random: Random, snapshot: Snapshot): LabelName {
    assert(snapshot.labels.length <= LABEL_COUNT_MAX)
    assert(snapshot.sequence >= 0)

    const names = label_names(snapshot)

    if (names.length === 0) return label_name_from('missing')
    if (random.one_in(16)) return label_name_from('missing')

    return random.pick(names)
}

function mostly<Item>(random: Random, choices: Choices<Item>): Item {
    assert(choices.valid.length > 0)
    assert(choices.invalid.length > 0)

    if (random.one_in(8)) return random.pick(choices.invalid)

    return random.pick(choices.valid)
}

function names_random(random: Random, snapshot: Snapshot): readonly LabelName[] {
    assert(snapshot.labels.length <= LABEL_COUNT_MAX)
    assert(snapshot.sequence >= 0)

    const pick = label_random.bind(undefined, random, snapshot)

    return Array.from({ length: random.below(3) }, pick)
}

function operation_catalog(random: Random, snapshot: Snapshot, kind: CatalogKind): Operation {
    assert(snapshot.projects.length <= PROJECT_COUNT_MAX)
    assert(kind.length > 0)

    switch (kind) {
        case 'label_create': {
            return { kind, name: mostly(random, LABEL_TEXTS) }
        }

        case 'label_delete': {
            return { kind, name: label_random(random, snapshot) }
        }

        case 'project_create': {
            return { key: mostly(random, PROJECT_KEYS), kind, name: mostly(random, PROJECT_NAMES) }
        }

        case 'project_rename': {
            const key = project_random(random, snapshot)

            return { key, kind, name: mostly(random, PROJECT_NAMES) }
        }

        default: {
            return unreachable(kind)
        }
    }
}

function operation_issue(random: Random, snapshot: Snapshot, kind: IssueKind): Operation {
    assert(snapshot.issues.length > 0)
    assert(kind.length > 0)

    switch (kind) {
        case 'comment_add': {
            const key = key_random(random, issue_keys(snapshot))

            return { body: mostly(random, BODIES), key, kind }
        }

        case 'issue_change': {
            const key = key_random(random, issue_keys(snapshot))

            return { change: change_random(random, snapshot), key, kind }
        }

        case 'issue_create': {
            return { draft: draft_random(random, snapshot), kind }
        }

        case 'issue_delete': {
            return { key: key_random(random, issue_keys(snapshot)), kind }
        }

        case 'issue_detail': {
            return { key: detail_key(random, issue_keys(snapshot)), kind }
        }

        default: {
            return unreachable(kind)
        }
    }
}

function parent_random(random: Random, keys: readonly IssueKey[]): IssueKey | undefined {
    assert(keys.length <= ISSUE_COUNT_MAX)
    assert(keys.every((key) => key.length > 0))

    if (keys.length === 0) return undefined
    if (random.one_in(2)) return undefined

    return key_random(random, keys)
}

function project_delete_key(random: Random, snapshot: Snapshot): ProjectKey {
    assert(snapshot.projects.length <= PROJECT_COUNT_MAX)
    assert(snapshot.projects.every((project) => project.key !== 'GONE'))

    if (random.one_in(2)) return project_key_from('GONE')

    return project_random(random, snapshot)
}

function project_random(random: Random, snapshot: Snapshot): ProjectKey {
    assert(snapshot.projects.length <= PROJECT_COUNT_MAX)
    assert(snapshot.sequence >= 0)

    const keys = snapshot.projects.map((project) => project.key)

    if (keys.length === 0) return project_key_from('OPS')
    if (random.one_in(8)) return project_key_from('OPS')

    return random.pick(keys)
}
