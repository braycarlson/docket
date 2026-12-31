import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { assert } from '../lib/assert'
import { is_status_closed, LABEL_HUES, STATUSES } from './issue'
import { issue_key_format, project_key_from } from './issue_key'
import { issue_groups } from './issue_order'
import {
    issues_labeled,
    label_counts,
    label_find,
    label_hues,
    label_sections,
    labels_inactive_visible,
    labels_sorted,
    labels_used,
} from './label_order'
import { label_name_from } from './text_rules'
import type { Issue, Label, LabelName, ProjectKey, Status } from './issue'
import type { LabelSections } from './label_order'


interface IssueSeed {
    readonly labels: readonly LabelName[]
    readonly project: ProjectKey
    readonly status: Status
}


const ISSUE_COUNT_MAX = 24
const LABEL_GONE = label_name_from('gone')
const NAME_API = label_name_from('api')
const NAME_PARSER = label_name_from('parser')
const NAME_UI = label_name_from('ui')
const NAMES_SORTED: readonly string[] = Object.freeze(['api', 'api-2', 'parser', 'ui'])
const PROJECT_API = project_key_from('API')
const PROJECT_WEB = project_key_from('WEB')
const PROJECTS: readonly ProjectKey[] = Object.freeze([PROJECT_API, PROJECT_WEB])

const NAMES: readonly LabelName[] = Object.freeze([
    NAME_UI,
    NAME_PARSER,
    label_name_from('api-2'),
    NAME_API,
])

const SEEDS: readonly IssueSeed[] = Object.freeze([
    { labels: [NAME_API, NAME_UI], project: PROJECT_WEB, status: 'todo' },
    { labels: [NAME_UI], project: PROJECT_WEB, status: 'done' },
    { labels: [NAME_UI], project: PROJECT_API, status: 'backlog' },
    { labels: [], project: PROJECT_API, status: 'todo' },
])

const ISSUES = Object.freeze(SEEDS.map((seed, index) => issue_build(seed, index)))
const LABELS = Object.freeze(NAMES.map((name): Label => ({ hue: 'blue', name })))

const LABEL = fc.constantFrom(undefined, LABEL_GONE, ...NAMES)
const PROJECT = fc.constantFrom(undefined, ...PROJECTS)


describe('issues_labeled', () => {
    test('keeps exactly the issues that carry the label, in their order', () => {
        fc.assert(fc.property(issues_arbitrary(), fc.constantFrom(...NAMES), (issues, name) => {
            const kept = issues_labeled(issues, name)
            const dropped = issues.filter((issue) => !kept.includes(issue))

            expect(kept.every((issue) => issue.labels.includes(name))).toBe(true)
            expect(dropped.some((issue) => issue.labels.includes(name))).toBe(false)
            expect(kept).toStrictEqual(issues.filter((issue) => kept.includes(issue)))
        }))

        const keys = issues_labeled(ISSUES, NAME_UI).map((issue) => issue.key)

        expect(keys).toStrictEqual(['WEB-1', 'WEB-2', 'API-3'])
        expect(issues_labeled(ISSUES, NAME_API)).toStrictEqual(ISSUES.slice(0, 1))
    })

    test('keeps every issue without a label to look for', () => {
        fc.assert(fc.property(issues_arbitrary(), (issues) => {
            expect(issues_labeled(issues, undefined)).toStrictEqual(issues)
            expect(issues_labeled(issues, LABEL_GONE)).toStrictEqual([])
        }))

        expect(issues_labeled(ISSUES, undefined)).toHaveLength(SEEDS.length)
        expect(issues_labeled([], NAME_UI)).toStrictEqual([])
    })
})

describe('label_counts', () => {
    test('counts each open issue once for each label it carries', () => {
        fc.assert(fc.property(issues_arbitrary(), (issues) => {
            const counts = label_counts(issues, undefined)
            const open = issues.filter((issue) => !is_status_closed(issue.status))
            const carried = open.reduce((total, issue) => total + issue.labels.length, 0)

            expect(counts_total(counts)).toBe(carried)
            expect(counts.has(LABEL_GONE)).toBe(false)
        }))

        expect(label_counts(ISSUES, undefined).get(NAME_UI)).toBe(2)
        expect(label_counts(ISSUES, undefined).get(NAME_API)).toBe(1)
        expect(label_counts(ISSUES, undefined).has(NAME_PARSER)).toBe(false)
        expect(label_counts([], undefined).size).toBe(0)
    })

    test('matches the open issues the list shows for the label', () => {
        fc.assert(fc.property(issues_arbitrary(), PROJECT, LABEL, (issues, project, name) => {
            fc.pre(name !== undefined)

            const counts = label_counts(issues, project)
            const groups = issue_groups(issues_labeled(issues, name), project, '')
            const open = groups.filter((group) => !is_status_closed(group.status))
            const rows = open.flatMap((group) => group.issues)

            expect(counts.get(name) ?? 0).toBe(rows.length)
            expect(counts.size).toBeLessThanOrEqual(NAMES.length)
        }))

        expect(label_counts(ISSUES, PROJECT_WEB).get(NAME_UI)).toBe(1)
        expect(label_counts(ISSUES, PROJECT_API).get(NAME_API)).toBeUndefined()
    })

    test('adds up over the projects', () => {
        fc.assert(fc.property(issues_arbitrary(), fc.constantFrom(...NAMES), (issues, name) => {
            const parts = PROJECTS.map((project) => label_counts(issues, project).get(name) ?? 0)
            const total = parts.reduce((sum, part) => sum + part, 0)

            expect(label_counts(issues, undefined).get(name) ?? 0).toBe(total)
            expect(total).toBeLessThanOrEqual(issues.length)
        }))

        const parts = PROJECTS.map((project) => label_counts(ISSUES, project).get(NAME_UI))

        expect(parts).toStrictEqual([1, 1])
    })
})

describe('label_sections', () => {
    test('hides a label whose issues are closed or in other projects', () => {
        const list = labels_arbitrary()

        fc.assert(fc.property(issues_arbitrary(), list, PROJECT, (issues, labels, project) => {
            const { active, inactive } = sections_of(labels, issues, project)
            const open = issues.filter((issue) => !is_status_closed(issue.status))
            const placed = open.filter((issue) => issue.project === (project ?? issue.project))
            const carried = new Set(placed.flatMap((issue) => issue.labels))
            const used = new Set(issues.flatMap((issue) => issue.labels))
            const hidden = labels.filter(({ name }) => used.has(name) && !carried.has(name))

            expect(new Set(inactive)).toStrictEqual(new Set(hidden))
            expect(active.some((label) => hidden.includes(label))).toBe(false)
            expect(active.length + inactive.length).toBe(labels.length)
        }))

        const { inactive } = sections_of(LABELS, ISSUES, PROJECT_API)

        expect(inactive.map((label) => label.name)).toStrictEqual([NAME_API])
        expect(sections_of([], ISSUES)).toStrictEqual({ active: [], inactive: [] })
    })

    test('keeps every label once and sorts each section by name', () => {
        fc.assert(fc.property(issues_arbitrary(), labels_arbitrary(), (issues, labels) => {
            const { active, inactive } = sections_of(labels, issues)
            const sorted = labels_sorted(labels)

            expect(active).toStrictEqual(sorted.filter((label) => active.includes(label)))
            expect(inactive).toStrictEqual(sorted.filter((label) => !active.includes(label)))
        }))

        const { active } = sections_of(LABELS, [])

        expect(active.map((label) => label.name)).toStrictEqual(NAMES_SORTED)
        expect(LABELS.map((label) => label.name)).toStrictEqual(NAMES)
    })
})

describe('labels_inactive_visible', () => {
    test('keeps the open label in view and hides the rest when collapsed', () => {
        const list = labels_arbitrary()

        fc.assert(fc.property(issues_arbitrary(), list, LABEL, (issues, labels, current) => {
            const sections = sections_of(labels, issues)
            const collapsed = labels_inactive_visible(sections, current, true)
            const shown = [...sections.active, ...collapsed].map((label) => label.name)
            const is_present = labels.some((label) => label.name === current)

            expect(collapsed.every((label) => label.name === current)).toBe(true)
            expect(collapsed.length).toBeLessThanOrEqual(1)
            expect(shown.some((name) => name === current)).toBe(is_present)
            expect(labels_inactive_visible(sections, current, false)).toBe(sections.inactive)
        }))

        const sections = sections_of(LABELS, ISSUES, PROJECT_API)
        const [visible] = labels_inactive_visible(sections, NAME_API, true)

        expect(visible?.name).toBe(NAME_API)
        expect(labels_inactive_visible(sections, LABEL_GONE, true)).toStrictEqual([])
        expect(labels_inactive_visible(sections, undefined, true)).toStrictEqual([])
    })
})

describe('the labels', () => {
    test('sort by name and lose none', () => {
        fc.assert(fc.property(labels_arbitrary(), (labels) => {
            const sorted = labels_sorted(labels)
            const names = labels.map((label) => label.name)
            const expected = NAMES_SORTED.filter((name) => names.some((other) => other === name))

            expect(sorted.map((label) => label.name)).toStrictEqual(expected)
            expect(labels.every((label) => sorted.includes(label))).toBe(true)
            expect(sorted).toHaveLength(labels.length)
        }))

        expect(labels_sorted([])).toStrictEqual([])
        expect(NAMES_SORTED).toHaveLength(NAMES.length)
    })

    test('give one hue whether found by name or read from the map', () => {
        fc.assert(fc.property(labels_arbitrary(), LABEL, (labels, name) => {
            fc.pre(name !== undefined)

            const label = label_find(labels, name)
            const is_present = labels.some((candidate) => candidate.name === name)

            expect(label !== undefined).toBe(is_present)
            expect(label_hues(labels).get(name)).toBe(label?.hue)
            expect(label_find(labels, undefined)).toBeUndefined()
        }))

        expect(label_find([], NAME_UI)).toBeUndefined()
        expect(label_hues([]).size).toBe(0)
        expect(label_hues([{ hue: 'blue', name: NAME_UI }]).get(NAME_UI)).toBe('blue')
    })
})


function closed_ms_for(status: Status): number | undefined {
    assert(STATUSES.includes(status))
    assert(STATUSES.length > 0)

    if (is_status_closed(status)) return 0

    return undefined
}

function counts_total(counts: ReadonlyMap<LabelName, number>): number {
    assert(counts.size <= NAMES.length)

    const total = counts.values().reduce((sum, count) => sum + count, 0)

    assert(total <= ISSUE_COUNT_MAX * NAMES.length)

    return total
}

function issue_build(seed: IssueSeed, index: number): Issue {
    assert(index >= 0)
    assert(index < ISSUE_COUNT_MAX)
    assert(seed.labels.length <= NAMES.length)

    return {
        blocked_by: [],
        closed_ms: closed_ms_for(seed.status),
        created_ms: 0,
        description: '',
        estimate_minutes: undefined,
        key: issue_key_format(seed.project, index + 1),
        labels: seed.labels,
        number: index + 1,
        parent: undefined,
        priority: 'none',
        project: seed.project,
        status: seed.status,
        title: 'Cache the list',
        updated_ms: 0,
    }
}

function issues_arbitrary(): fc.Arbitrary<readonly Issue[]> {
    assert(NAMES.length > 0)
    assert(PROJECTS.length > 1)

    const seed = fc.record({
        labels: fc.subarray([...NAMES]),
        project: fc.constantFrom(...PROJECTS),
        status: fc.constantFrom(...STATUSES),
    })

    const seeds = fc.array(seed, { maxLength: ISSUE_COUNT_MAX })

    return seeds.map((list) => list.map((item, index) => issue_build(item, index)))
}

function label_name(label: Label): LabelName {
    assert(label.name.length > 0)
    assert(LABEL_HUES.includes(label.hue))

    return label.name
}

function labels_arbitrary(): fc.Arbitrary<readonly Label[]> {
    assert(NAMES.length > 0)
    assert(LABEL_HUES.length > 0)

    const label = fc.record({
        hue: fc.constantFrom(...LABEL_HUES),
        name: fc.constantFrom(...NAMES),
    })

    return fc.uniqueArray(label, { selector: label_name })
}

function sections_of(
    labels: readonly Label[],
    issues: readonly Issue[],
    project?: ProjectKey,
): LabelSections {
    assert(labels.length <= NAMES.length)
    assert(issues.length <= ISSUE_COUNT_MAX)

    return label_sections(labels, label_counts(issues, project), labels_used(issues))
}
