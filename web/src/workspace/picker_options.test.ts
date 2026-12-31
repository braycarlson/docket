import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { ESTIMATE_PRESETS_MINUTES } from '../domain/estimate'
import { PRIORITIES, PRIORITY_TITLES, STATUS_TITLES, STATUSES } from '../domain/issue'
import { issue_key_format, project_key_from } from '../domain/issue_key'
import { label_name_from } from '../domain/text_rules'
import { assert } from '../lib/assert'
import { picker_options } from './picker_options'
import type { Issue, IssueKey, Label, Project, ProjectKey } from '../domain/issue'
import type { PickerContext, PickerOption } from './picker_options'
import type { PickerKind } from './workspace_state'


interface ContextRequest {
    readonly issue: Issue | undefined
    readonly issues: readonly Issue[]
    readonly kind: PickerKind
    readonly query: string
}

interface Forest {
    readonly issue: Issue
    readonly issues: readonly Issue[]
}

interface ForestNode {
    readonly is_web: boolean
    readonly parent: number
}


const FOREST_SIZE_MAX = 24
const PALETTE_ACTION_KINDS = Object.freeze(['action', 'action', 'action', 'action'])
const PROJECT_API = project_key_from('API')
const PROJECT_WEB = project_key_from('WEB')
const QUERY_LENGTH_MAX = 256

const LABELS: readonly Label[] = Object.freeze([
    { hue: 'green', name: label_name_from('bug') },
    { hue: 'violet', name: label_name_from('security') },
    { hue: 'yellow', name: label_name_from('ux') },
])

const PROJECTS: readonly Project[] = Object.freeze([
    { created_ms: 0, key: PROJECT_API, name: 'Billing API' },
    { created_ms: 0, key: PROJECT_WEB, name: 'Web App' },
])

const QUERIES = Object.freeze(['', 'go', 'GO TO', 'web', 'issue', 'WEB-1', 'zzz'])


describe('picker_options for one field', () => {
    test('lists every priority once and checks the current one', () => {
        for (let index = 0; index < PRIORITIES.length; index += 1) {
            const priority = PRIORITIES[index]

            assert(priority !== undefined)

            const issue = issue_build({ number: 1, priority })
            const options = picker_options(context_single('priority', issue))
            const titles = PRIORITIES.map((candidate) => PRIORITY_TITLES[candidate])

            expect(options.map((option) => option.label)).toStrictEqual(titles)
            expect(checked_values(options)).toStrictEqual([{ kind: 'priority', priority }])
        }
    })

    test('numbers the statuses in workflow order and checks the current one', () => {
        const issue = issue_build({ number: 1, status: 'in_review' })
        const options = picker_options(context_single('status', issue))
        const titles = STATUSES.map((status) => STATUS_TITLES[status])

        expect(options.map((option) => option.label)).toStrictEqual(titles)
        expect(options.map((option) => option.hint)).toStrictEqual(['1', '2', '3', '4', '5', '6'])
        expect(checked_values(options)).toStrictEqual([{ kind: 'status', status: 'in_review' }])
    })

    test('offers the estimate presets, no estimate, and a typed estimate', () => {
        const issue = issue_build({ estimate_minutes: 120, number: 1 })
        const presets = picker_options(context_single('estimate', issue))

        expect(presets).toHaveLength(ESTIMATE_PRESETS_MINUTES.length + 1)
        expect(checked_values(presets)).toStrictEqual([{ kind: 'estimate', minutes: 120 }])
        expect(presets.at(-1)?.value).toStrictEqual({ kind: 'estimate', minutes: undefined })

        const typed = picker_options({ ...context_single('estimate', issue), query: '1.5h' })

        expect(typed.at(-1)?.label).toBe('Set 1.5h')
        expect(typed.at(-1)?.value).toStrictEqual({ kind: 'estimate', minutes: 1.5 * 60 })

        const vague = picker_options({ ...context_single('estimate', issue), query: 'soon' })

        expect(vague.every((option) => option.id !== 'estimate:custom')).toBe(true)
    })

    test('checks the issue labels and offers to create a new label name', () => {
        const issue = issue_build({ labels: [label_name_from('ux')], number: 1 })
        const context = context_single('labels', issue)
        const options = picker_options(context)

        expect(options.map((option) => option.label)).toStrictEqual(['bug', 'security', 'ux'])
        expect(checked_values(options)).toStrictEqual([{ kind: 'label', name: 'ux' }])

        const fresh = picker_options({ ...context, query: 'regression' })

        expect(fresh.at(-1)?.value).toStrictEqual({ kind: 'label_new', name: 'regression' })

        const reversed = picker_options({ ...context, labels: LABELS.toReversed() })

        expect(reversed).toStrictEqual(options)

        const taken = picker_options({ ...context, query: 'bug' })
        const invalid = picker_options({ ...context, query: 'Needs Triage' })

        expect(taken.some((option) => option.value.kind === 'label_new')).toBe(false)
        expect(invalid.some((option) => option.value.kind === 'label_new')).toBe(false)
    })
})

describe('picker_options for related issues', () => {
    test('leaves the issue, its descendants, and other projects out of the parents', () => {
        fc.assert(fc.property(forest_arbitrary(), (forest) => {
            const context = context_build({ ...forest, kind: 'parent', query: '' })
            const options = picker_options(context)
            const excluded = descendants_reference(forest.issues, forest.issue.key)

            const expected = forest.issues
                .filter((issue) => issue.project === forest.issue.project)
                .filter((issue) => !excluded.has(issue.key))
                .map((issue) => issue.key)

            const keys = options.flatMap((option) => option_key(option))

            expect(keys.toSorted(text_compare)).toStrictEqual(expected.toSorted(text_compare))
            expect(options[0]?.value).toStrictEqual({ key: undefined, kind: 'issue' })
        }))
    })

    test('leaves the issue out of the blockers and checks its blockers', () => {
        const blocker = issue_build({ number: 2 })
        const other = issue_build({ number: 3 })
        const issue = issue_build({ blocked_by: [blocker.key], number: 1 })
        const issues = [issue, blocker, other]
        const context = context_build({ issue, issues, kind: 'blockers', query: '' })
        const options = picker_options(context)
        const keys = options.flatMap((option) => option_key(option))

        expect(keys).toStrictEqual([blocker.key, other.key])
        expect(checked_values(options)).toStrictEqual([{ key: blocker.key, kind: 'issue' }])
    })
})

describe('picker_options in the palette', () => {
    test('lists the actions, the projects, the labels, then the issues', () => {
        const issue = issue_build({ number: 1 })
        const issues = [issue]
        const context = context_build({ issue: undefined, issues, kind: 'palette', query: '' })
        const options = picker_options(context)
        const kinds = options.map((option) => option.value.kind)

        expect(kinds).toStrictEqual([
            ...PALETTE_ACTION_KINDS,
            ...PROJECTS.map(() => 'project'),
            ...LABELS.map(() => 'label_open'),
            'issue',
        ])

        expect(options.at(-1)?.label).toBe(`${issue.key} ${issue.title}`)
    })

    test('offers to delete only the project and the label that are open', () => {
        const [label] = LABELS

        assert(label !== undefined)

        const context = context_build({ issue: undefined, issues: [], kind: 'palette', query: '' })
        const open = { ...context, label: label.name, project: PROJECT_WEB }
        const closed = picker_options(context).filter((option) => is_deletion(option))
        const offered = picker_options(open).filter((option) => is_deletion(option))

        expect(closed).toStrictEqual([])

        expect(offered.map((option) => option.label)).toStrictEqual([
            'Delete Web App',
            'Delete label bug',
        ])
    })

    test('lists the labels by name, whatever order they were created in', () => {
        const context = context_build({ issue: undefined, issues: [], kind: 'palette', query: '' })
        const options = picker_options({ ...context, labels: LABELS.toReversed() })
        const listed = options.filter((option) => option.value.kind === 'label_open')

        expect(listed.map((option) => option.label)).toStrictEqual([
            'Go to label bug',
            'Go to label security',
            'Go to label ux',
        ])
    })

    test('keeps exactly the options whose label contains the query, ignoring case', () => {
        const details = fc.check(fc.property(fc.constantFrom(...QUERIES), palette_query_holds))

        expect(details.errorInstance).toBeNull()
        expect(details.numRuns).toBeGreaterThan(0)
    })
})

describe('picker_options with several words', () => {
    test('keeps the words of a command together', () => {
        const context = context_build({
            issue: undefined,
            issues: [],
            kind: 'palette',
            query: 'go to label ui',
        })

        const labels: readonly Label[] = [
            { hue: 'green', name: label_name_from('build') },
            { hue: 'violet', name: label_name_from('ui') },
        ]

        const options = picker_options({ ...context, labels })

        expect(options.map((option) => option.label)).toStrictEqual(['Go to label ui'])
    })

    test('hides the options that hold it and the issues labeled with it', () => {
        const labeled = issue_build({ labels: [label_name_from('bug')], number: 1 })
        const titled = issue_build({ number: 2, title: 'A bug stops the upload' })
        const plain = issue_build({ number: 3, title: 'Debug the upload' })
        const issues = [labeled, titled, plain]
        const context = context_build({ issue: undefined, issues, kind: 'palette', query: '-bug' })
        const options = picker_options(context)
        const all = picker_options({ ...context, query: '' })
        const hidden = all.filter((option) => options.every((kept) => kept.id !== option.id))
        const both = picker_options({ ...context, query: '-bug upload' })

        expect(hidden.map((option) => option.label)).toStrictEqual([
            'Go to label bug',
            'WEB-1 Retry failed uploads',
            'WEB-2 A bug stops the upload',
        ])

        expect(both.map((option) => option.label)).toStrictEqual(['WEB-3 Debug the upload'])
    })

    test('keeps a descendant out of the parents when its line is hidden', () => {
        const issue = issue_build({ number: 1 })
        const labels = [label_name_from('bug')]
        const child = issue_build({ labels, number: 2, parent: issue.key })
        const grandchild = issue_build({ number: 3, parent: child.key })
        const other = issue_build({ number: 4 })
        const issues = [issue, child, grandchild, other]
        const context = context_build({ issue, issues, kind: 'parent', query: '-bug' })
        const keys = picker_options(context).flatMap((option) => option_key(option))

        expect(keys).toStrictEqual([other.key])
    })
})


function checked_values(options: readonly PickerOption[]): readonly PickerOption['value'][] {
    assert(options.length > 0)
    assert(options.every((option) => option.id.length > 0))

    return options.filter((option) => option.is_checked).map((option) => option.value)
}

function context_build(request: ContextRequest): PickerContext {
    assert(request.query.length <= QUERY_LENGTH_MAX)
    assert(request.issue === undefined || request.issues.includes(request.issue))

    return { ...request, label: undefined, labels: LABELS, project: undefined, projects: PROJECTS }
}

function context_single(kind: PickerKind, issue: Issue): PickerContext {
    assert(kind !== 'palette')
    assert(issue.number >= 1)

    return context_build({ issue, issues: [issue], kind, query: '' })
}

function descendants_reference(issues: readonly Issue[], root: IssueKey): ReadonlySet<IssueKey> {
    assert(issues.length <= FOREST_SIZE_MAX)
    assert(root.length > 0)

    const found = new Set<IssueKey>([root])
    const queue: IssueKey[] = [root]

    for (let head = 0; head < queue.length; head += 1) {
        const parent = queue[head]

        for (let index = 0; index < issues.length; index += 1) {
            const child = issues[index]

            assert(child !== undefined)

            if (child.parent === parent) {
                assert(!found.has(child.key), `${child.key} has two parents in the forest`)

                found.add(child.key)
                queue.push(child.key)
            }
        }
    }

    return found
}

function forest_arbitrary(): fc.Arbitrary<Forest> {
    assert(FOREST_SIZE_MAX >= PROJECTS.length)
    assert(PROJECTS.length === 2)

    const node = fc.record({ is_web: fc.boolean(), parent: fc.nat() })
    const nodes = fc.array(node, { maxLength: FOREST_SIZE_MAX, minLength: 1 })

    return fc.tuple(nodes, fc.nat()).map(([records, pick]) => forest_build(records, pick))
}

function forest_build(records: readonly ForestNode[], pick: number): Forest {
    assert(records.length > 0)
    assert(records.length <= FOREST_SIZE_MAX)
    assert(Number.isSafeInteger(pick))

    const issues: Issue[] = []

    for (let index = 0; index < records.length; index += 1) {
        const record = records[index]

        assert(record !== undefined)

        const project = forest_project(record)
        const parent = issues[record.parent % (index + 1)]

        issues.push(issue_build({ number: index + 1, parent: parent_in(parent, project), project }))
    }

    const issue = issues[pick % issues.length]

    assert(issue !== undefined)

    return { issue, issues }
}

function forest_project(record: ForestNode): ProjectKey {
    assert(Number.isSafeInteger(record.parent))
    assert(record.parent >= 0)

    if (record.is_web) return PROJECT_WEB

    return PROJECT_API
}

function is_deletion(option: PickerOption): boolean {
    assert(option.id.length > 0)
    assert(option.label.length > 0)

    return option.label.startsWith('Delete')
}

function issue_build(fields: Partial<Issue> & Pick<Issue, 'number'>): Issue {
    assert(fields.number >= 1)
    assert(fields.number <= FOREST_SIZE_MAX)

    const project = fields.project ?? PROJECT_WEB

    return {
        blocked_by: [],
        closed_ms: undefined,
        created_ms: 0,
        description: '',
        estimate_minutes: undefined,
        labels: [],
        parent: undefined,
        priority: 'none',
        status: 'todo',
        title: 'Retry failed uploads',
        updated_ms: 0,
        ...fields,
        key: issue_key_format(project, fields.number),
        project,
    }
}

function option_key(option: PickerOption): readonly IssueKey[] {
    assert(option.id.length > 0)
    assert(option.label.length > 0)

    if (option.value.kind !== 'issue') return []
    if (option.value.key === undefined) return []

    return [option.value.key]
}

function palette_query_holds(query: string): void {
    expect(QUERIES).toContain(query)

    const issues = [issue_build({ number: 1 }), issue_build({ number: 2, title: 'Go live' })]
    const context = context_build({ issue: undefined, issues, kind: 'palette', query })
    const all = picker_options({ ...context, query: '' })
    const needle = query.trim().toLowerCase()
    const expected = all.filter((option) => option.label.toLowerCase().includes(needle))

    expect(picker_options(context)).toStrictEqual(expected)
}

function parent_in(parent: Issue | undefined, project: ProjectKey): IssueKey | undefined {
    assert(parent === undefined || parent.number >= 1)
    assert(project.length > 0)

    if (parent === undefined) return undefined
    if (parent.project !== project) return undefined

    return parent.key
}

function text_compare(left: string, right: string): number {
    assert(left.length > 0)
    assert(right.length > 0)

    return left.localeCompare(right)
}
