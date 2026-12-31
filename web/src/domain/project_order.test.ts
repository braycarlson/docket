import fc from 'fast-check'
import { describe, expect, test } from 'vitest'

import { assert } from '../lib/assert'
import { project_key_from } from './issue_key'
import { PROJECT_COUNT_MAX } from './limits'
import { inactive_visible, project_at, project_position, project_sections } from './project_order'
import type { Project, ProjectKey } from './issue'
import type { ProjectSections } from './project_order'


interface Board {
    readonly counts: ReadonlyMap<ProjectKey, number>
    readonly projects: readonly Project[]
}


const COUNT_OPEN_MAX = 3
const CREATED_MS = 1_795_975_200_000
const PROJECT_GONE = project_key_from('GONE')

const COUNT = fc.option(fc.nat({ max: COUNT_OPEN_MAX }), { nil: undefined })
const COUNTS = fc.array(COUNT, { maxLength: PROJECT_COUNT_MAX, minLength: PROJECT_COUNT_MAX })
const NUMBER = fc.nat({ max: PROJECT_COUNT_MAX - 1 })
const NUMBERS = fc.uniqueArray(NUMBER, { maxLength: PROJECT_COUNT_MAX })
const BOARD = fc.tuple(NUMBERS, COUNTS).map(([numbers, counts]) => board_of(numbers, counts))


describe('project_sections', () => {
    test('splits the board by open issues and keeps the board order in each section', () => {
        fc.assert(fc.property(BOARD, (board) => {
            assert(board.projects.length <= PROJECT_COUNT_MAX)

            const sections = project_sections(board.projects, board.counts)
            const keys = board.projects.map((project) => project.key)

            expect(keys_sorted(sections_keys(sections))).toStrictEqual(keys_sorted(keys))
            expect(sections.active.every((project) => is_open(board, project))).toBe(true)
            expect(sections.inactive.some((project) => is_open(board, project))).toBe(false)
            expect(is_in_board_order(sections.active, board)).toBe(true)
            expect(is_in_board_order(sections.inactive, board)).toBe(true)
        }))
    })

    test('numbers the active projects first, and position inverts project_at', () => {
        fc.assert(fc.property(BOARD, (board) => {
            assert(board.projects.length <= PROJECT_COUNT_MAX)

            const sections = project_sections(board.projects, board.counts)

            for (let position = 0; position < board.projects.length; position += 1) {
                const project = project_at(sections, position)

                assert(project !== undefined)

                expect(project_position(sections, project.key)).toBe(position)
                expect(position < sections.active.length).toBe(is_open(board, project))
            }

            expect(project_at(sections, board.projects.length)).toBeUndefined()
            expect(project_position(sections, PROJECT_GONE)).toBeUndefined()
        }))
    })
})

describe('inactive_visible', () => {
    test('keeps the current project in view and hides the rest when collapsed', () => {
        const pick = fc.nat({ max: PROJECT_COUNT_MAX })

        fc.assert(fc.property(BOARD, pick, fc.boolean(), (board, index, is_collapsed) => {
            assert(index <= PROJECT_COUNT_MAX)

            const sections = project_sections(board.projects, board.counts)
            const current = board.projects[index]?.key
            const visible = inactive_visible(sections, current, is_collapsed)
            const shown = [...sections.active, ...visible].map((project) => project.key)

            expect(visible.every((project) => sections.inactive.includes(project))).toBe(true)

            if (current !== undefined) expect(shown).toContain(current)

            if (is_collapsed) {
                expect(visible.every((project) => project.key === current)).toBe(true)
            } else {
                expect(visible).toStrictEqual(sections.inactive)
            }
        }))
    })
})


function board_of(numbers: readonly number[], counts: readonly (number | undefined)[]): Board {
    assert(numbers.length <= PROJECT_COUNT_MAX)
    assert(counts.length === PROJECT_COUNT_MAX)

    const projects = numbers.map((number) => project_of(number))
    const open = new Map<ProjectKey, number>()

    for (let index = 0; index < projects.length; index += 1) {
        const project = projects[index]
        const number = numbers[index]

        assert(project !== undefined)
        assert(number !== undefined)

        const count = counts[number]

        if (count !== undefined) open.set(project.key, count)
    }

    return { counts: open, projects }
}

function is_in_board_order(part: readonly Project[], board: Board): boolean {
    assert(part.length <= board.projects.length)
    assert(board.projects.length <= PROJECT_COUNT_MAX)

    let matched = 0

    for (let index = 0; index < board.projects.length; index += 1) {
        if (board.projects[index] === part[matched]) matched += 1
    }

    return matched === part.length
}

function is_open(board: Board, project: Project): boolean {
    assert(board.projects.includes(project))
    assert(project.key.length > 0)

    return (board.counts.get(project.key) ?? 0) > 0
}

function keys_sorted(keys: readonly ProjectKey[]): readonly ProjectKey[] {
    assert(keys.length <= PROJECT_COUNT_MAX)
    assert(keys.every((key) => key.length > 0))

    return keys.toSorted((left, right) => left.localeCompare(right))
}

function project_of(number: number): Project {
    assert(Number.isSafeInteger(number))
    assert(number < PROJECT_COUNT_MAX)

    const text = String(number)

    return {
        created_ms: CREATED_MS + number,
        key: project_key_from(`P${text}`),
        name: `Project ${text}`,
    }
}

function sections_keys(sections: ProjectSections): readonly ProjectKey[] {
    assert(sections.active.length + sections.inactive.length <= PROJECT_COUNT_MAX)
    assert(sections.active.every((project) => !sections.inactive.includes(project)))

    return [...sections.active, ...sections.inactive].map((project) => project.key)
}
