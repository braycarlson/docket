import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { assert } from '../lib/assert'
import { is_status_closed, PRIORITIES, PRIORITY_RANKS, STATUSES } from './issue'
import { issue_key_format, project_key_from } from './issue_key'
import {
    GROUP_PAGE_LENGTH,
    group_reach,
    group_rows,
    group_shown_reaching,
    groups_shown_initial,
    is_issue_listed,
    is_issue_match,
    issue_groups,
    STATUS_DISPLAY_ORDER,
} from './issue_order'
import { label_name_from } from './text_rules'
import type { Issue, ProjectKey, Status } from './issue'
import type { IssueGroup } from './issue_order'


interface IssuePair {
    readonly left: Issue
    readonly right: Issue
}


const FILTERS = Object.freeze([
    '',
    '-',
    '-the',
    '-parser -uploads',
    'the -list',
    'fix -api the',
    'api -1',
])

const GROUP_LENGTH_MAX = GROUP_PAGE_LENGTH * 4
const ISSUE_COUNT_MAX = 40

const PROJECTS: readonly ProjectKey[] = Object.freeze([
    project_key_from('API'),
    project_key_from('WEB'),
])

const SHOWN = fc.integer({ max: GROUP_LENGTH_MAX, min: GROUP_PAGE_LENGTH })

const TITLES = Object.freeze([
    'Cache the list',
    'Fix the parser',
    'Index payments',
    'Retry uploads',
])


describe('issue_groups', () => {
    test('partitions the visible issues by status in display order', () => {
        const project = fc.constantFrom(undefined, ...PROJECTS)

        fc.assert(fc.property(issues_arbitrary(), project, (issues, selected) => {
            const groups = issue_groups(issues, selected, '')
            const visible = issues.filter((issue) => is_project_shown(issue, selected))
            const keys = groups.flatMap((group) => group.issues.map((issue) => issue.key))

            expect(groups.map((group) => group.status)).toStrictEqual(STATUS_DISPLAY_ORDER)
            expect(keys_sorted(keys)).toStrictEqual(keys_sorted(visible.map((issue) => issue.key)))

            for (let index = 0; index < groups.length; index += 1) {
                const group = groups[index]

                expect(group?.issues.every((issue) => issue.status === group.status)).toBe(true)
            }
        }))

        expect(issue_groups([], undefined, '')).toHaveLength(STATUSES.length)
        expect(new Set(STATUS_DISPLAY_ORDER)).toStrictEqual(new Set(STATUSES))
    })

    test('orders each open group by priority, then most recently updated', () => {
        fc.assert(fc.property(issues_arbitrary(), (issues) => {
            const groups = issue_groups(issues, undefined, '')
            const pairs = groups.flatMap((group) => issue_pairs(group.issues))

            expect(groups).toHaveLength(STATUSES.length)
            expect(pairs.every((pair) => is_order_held(pair))).toBe(true)
        }))

        expect(PRIORITY_RANKS.urgent).toBeLessThan(PRIORITY_RANKS.low)
        expect(PRIORITY_RANKS.low).toBeLessThan(PRIORITY_RANKS.none)
    })

    test('orders each closed group by most recently closed', () => {
        fc.assert(fc.property(issues_arbitrary(), (issues) => {
            const groups = issue_groups(issues, undefined, '')
            const closed = groups.filter((group) => is_status_closed(group.status))
            const pairs = closed.flatMap((group) => issue_pairs(group.issues))

            expect(closed.map((group) => group.status)).toStrictEqual(['done', 'canceled'])
            expect(pairs.every((pair) => is_closed_order_held(pair))).toBe(true)
        }))

        const pair: IssuePair = { left: issue_done(2), right: issue_done(1) }

        expect(is_closed_order_held(pair)).toBe(true)
        expect(is_closed_order_held({ left: pair.right, right: pair.left })).toBe(false)
    })

    test('filters by key, title, or label, ignoring case', () => {
        fc.assert(fc.property(issues_arbitrary(), (issues) => {
            const groups = issue_groups(issues, undefined, 'PARSER')
            const keys = groups.flatMap((group) => group.issues.map((issue) => issue.key))
            const expected = issues.filter((issue) => issue.title.includes('parser'))

            expect(keys).toHaveLength(expected.length)
            expect(keys.every((key) => expected.some((issue) => issue.key === key))).toBe(true)
        }))

        expect(is_issue_match(issue_done(1), 'CACHE')).toBe(true)
    })
})


describe('is_issue_listed', () => {
    test('picks the same issues as the groups', () => {
        const filters = fc.constantFrom(...FILTERS)
        const project = fc.constantFrom(undefined, ...PROJECTS)

        fc.assert(fc.property(issues_arbitrary(), project, filters, (issues, selected, filter) => {
            const view = { collapsed: [], filter, label: undefined, project: selected }
            const groups = issue_groups(issues, selected, filter)
            const keys = groups.flatMap((group) => group.issues.map((issue) => issue.key))
            const listed = issues.filter((issue) => is_issue_listed(issue, view))

            expect(keys_sorted(keys)).toStrictEqual(keys_sorted(listed.map((issue) => issue.key)))
        }))

        const view = { collapsed: [], label: undefined, project: undefined }

        expect(is_issue_listed(issue_done(1), { ...view, filter: '-parser' })).toBe(true)
        expect(is_issue_listed(issue_done(1), { ...view, filter: '-cache' })).toBe(false)
    })
})


describe('is_issue_match', () => {
    const issue: Issue = { ...issue_done(1), labels: [label_name_from('code-parser')] }

    test('finds any part of a label', () => {
        expect(is_issue_match(issue, 'parser')).toBe(true)
        expect(is_issue_match(issue, ' CODE ')).toBe(true)
        expect(is_issue_match(issue, 'code-parser')).toBe(true)
        expect(is_issue_match(issue, 'lexer')).toBe(false)
        expect(is_issue_match(issue, 'api-1')).toBe(true)
        expect(is_issue_match(issue, '')).toBe(true)
    })

    test('hides an issue with an excluded word in its key, title, or labels', () => {
        const hiding = ['-list', '-LIST', '-parser', '-code-parser', '-api', '-api-1', 'cache -1']
        const keeping = ['-', '-lis', '-parse', '-lexer', '-web -lexer', 'cache -lexer', 'the -2']

        expect(hiding.filter((filter) => is_issue_match(issue, filter))).toStrictEqual([])
        expect(keeping.filter((filter) => !is_issue_match(issue, filter))).toStrictEqual([])
        expect(is_issue_match(issue, '-lexer -list')).toBe(false)
        expect(is_issue_match(issue, 'lexer -web')).toBe(false)
    })

    test('finds the text around an excluded word as one phrase', () => {
        expect(is_issue_match(issue, 'cache the list')).toBe(true)
        expect(is_issue_match(issue, 'cache -lexer the list -web')).toBe(true)
        expect(is_issue_match(issue, 'cache -lexer list')).toBe(false)
    })
})


describe('group paging', () => {
    test('shows the first rows of a group up to the shown count', () => {
        fc.assert(fc.property(group_arbitrary(), SHOWN, (group, shown) => {
            const rows = group_rows(group, shown)

            expect(rows).toHaveLength(Math.min(group.issues.length, shown))
            expect(rows).toStrictEqual(group.issues.slice(0, rows.length))
        }))

        const group: IssueGroup = { issues: issues_done(3), status: 'done' }

        expect(group_rows(group, GROUP_PAGE_LENGTH)).toHaveLength(3)
    })

    test('grows the shown count by whole pages to reach a row', () => {
        const property = fc.property(
            group_arbitrary(),
            SHOWN,
            fc.nat({ max: GROUP_LENGTH_MAX }),
            (group, shown, draw) => {
                const position = draw % Math.max(1, group.issues.length)
                const issue = group.issues[position]

                fc.pre(issue !== undefined)

                const reached = group_shown_reaching(group, issue.key, shown)
                const rows = group_rows(group, reached)

                expect(rows.some((row) => row.key === issue.key)).toBe(true)
                expect(reached).toBeGreaterThanOrEqual(shown)
                expect(reached === shown || reached % GROUP_PAGE_LENGTH === 0).toBe(true)
                expect(reached === shown || reached - GROUP_PAGE_LENGTH <= position).toBe(true)
            },
        )

        fc.assert(property)
    })

    test('names the group of a row and the pages that reach it', () => {
        const groups = issue_groups(issues_done(GROUP_LENGTH_MAX), undefined, '')
        const shown = groups_shown_initial(GROUP_PAGE_LENGTH)
        const last = groups.find((group) => group.status === 'done')?.issues.at(-1)

        assert(last !== undefined)

        const missing = issue_key_format(project_key_from('WEB'), last.number)

        expect(group_reach(groups, shown, last.key)).toStrictEqual({
            shown: GROUP_LENGTH_MAX,
            status: 'done',
        })

        expect(group_reach(groups, shown, missing)).toBeUndefined()
    })
})


function group_arbitrary(): fc.Arbitrary<IssueGroup> {
    assert(GROUP_LENGTH_MAX > GROUP_PAGE_LENGTH)
    assert(PROJECTS.length > 0)

    const length = fc.nat({ max: GROUP_LENGTH_MAX })

    return length.map((count) => ({ issues: issues_done(count), status: 'done' }))
}

function closed_ms_for(status: Status, closed_ms: number): number | undefined {
    assert(STATUSES.includes(status))
    assert(Number.isSafeInteger(closed_ms))

    if (is_status_closed(status)) return closed_ms

    return undefined
}

function issues_done(count: number): readonly Issue[] {
    assert(Number.isSafeInteger(count))
    assert(count <= GROUP_LENGTH_MAX)

    const issues: Issue[] = []

    for (let number = 1; number <= count; number += 1) {
        issues.push(issue_done(number))
    }

    return issues
}

function is_closed_order_held(pair: IssuePair): boolean {
    assert(pair.left.closed_ms !== undefined)
    assert(pair.right.closed_ms !== undefined)

    return pair.left.closed_ms >= pair.right.closed_ms
}

function is_order_held(pair: IssuePair): boolean {
    assert(pair.left.key !== pair.right.key)
    assert(pair.left.status === pair.right.status)

    const rank_left = PRIORITY_RANKS[pair.left.priority]
    const rank_right = PRIORITY_RANKS[pair.right.priority]

    if (is_status_closed(pair.left.status)) return true
    if (rank_left !== rank_right) return rank_left < rank_right

    return pair.left.updated_ms >= pair.right.updated_ms
}

function issue_done(number: number): Issue {
    assert(Number.isSafeInteger(number))
    assert(number >= 1)

    const [project] = PROJECTS

    assert(project !== undefined)

    return {
        blocked_by: [],
        closed_ms: number,
        created_ms: 0,
        description: '',
        estimate_minutes: undefined,
        key: issue_key_format(project, number),
        labels: [],
        number,
        parent: undefined,
        priority: 'none',
        project,
        status: 'done',
        title: 'Cache the list',
        updated_ms: number,
    }
}

function is_project_shown(issue: Issue, project: ProjectKey | undefined): boolean {
    assert(issue.key.length > 0)
    assert(project === undefined || project.length > 0)

    if (project === undefined) return true

    return issue.project === project
}

function issue_pairs(issues: readonly Issue[]): readonly IssuePair[] {
    assert(issues.length <= ISSUE_COUNT_MAX)
    assert(issues.every((issue) => issue.number >= 1))

    const pairs: IssuePair[] = []

    for (let index = 1; index < issues.length; index += 1) {
        const left = issues[index - 1]
        const right = issues[index]

        assert(left !== undefined)
        assert(right !== undefined)

        pairs.push({ left, right })
    }

    return pairs
}

function issues_arbitrary(): fc.Arbitrary<readonly Issue[]> {
    assert(PROJECTS.length > 0)
    assert(TITLES.length > 0)

    const issue = fc.record({
        closed_ms: fc.integer({ max: 1_000_000, min: 0 }),
        priority: fc.constantFrom(...PRIORITIES),
        project: fc.constantFrom(...PROJECTS),
        status: fc.constantFrom(...STATUSES),
        title: fc.constantFrom(...TITLES),
        updated_ms: fc.integer({ max: 1_000_000, min: 0 }),
    })

    const records = fc.array(issue, { maxLength: ISSUE_COUNT_MAX })

    return records.map((list) => list.map((record, index) => ({
        blocked_by: [],
        closed_ms: closed_ms_for(record.status, record.closed_ms),
        created_ms: 0,
        description: '',
        estimate_minutes: undefined,
        key: issue_key_format(record.project, index + 1),
        labels: [],
        number: index + 1,
        parent: undefined,
        priority: record.priority,
        project: record.project,
        status: record.status,
        title: record.title,
        updated_ms: record.updated_ms,
    })))
}

function keys_sorted(keys: readonly string[]): readonly string[] {
    assert(keys.length <= ISSUE_COUNT_MAX)
    assert(keys.every((key) => key.length > 0))

    return keys.toSorted((left, right) => left.localeCompare(right))
}
