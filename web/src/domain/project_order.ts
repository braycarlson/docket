import { assert } from '../lib/assert'
import { is_status_closed } from './issue'
import { ISSUE_COUNT_MAX, PROJECT_COUNT_MAX } from './limits'
import type { Issue, Project, ProjectKey } from './issue'


export interface ProjectSections {
    readonly active: readonly Project[]
    readonly inactive: readonly Project[]
}


export function inactive_visible(
    sections: ProjectSections,
    current: ProjectKey | undefined,
    is_collapsed: boolean,
): readonly Project[] {
    assert(sections.inactive.length <= PROJECT_COUNT_MAX)
    assert(current === undefined || current.length > 0)

    if (!is_collapsed) return sections.inactive

    return sections.inactive.filter((project) => project.key === current)
}

export function project_at(sections: ProjectSections, position: number): Project | undefined {
    assert(sections.active.length + sections.inactive.length <= PROJECT_COUNT_MAX)
    assert(Number.isSafeInteger(position))
    assert(position >= 0)

    const { active, inactive } = sections

    if (position < active.length) return active[position]

    return inactive[position - active.length]
}

export function project_counts(issues: readonly Issue[]): ReadonlyMap<ProjectKey, number> {
    assert(issues.length <= ISSUE_COUNT_MAX)
    assert(issues.every((issue) => issue.project.length > 0))

    const counts = new Map<ProjectKey, number>()

    for (let index = 0; index < issues.length; index += 1) {
        const issue = issues[index]

        assert(issue !== undefined)

        if (!is_status_closed(issue.status)) {
            counts.set(issue.project, (counts.get(issue.project) ?? 0) + 1)
        }
    }

    return counts
}

export function project_find(
    projects: readonly Project[],
    key: ProjectKey | undefined,
): Project | undefined {
    assert(projects.length <= PROJECT_COUNT_MAX)
    assert(key === undefined || key.length > 0)

    if (key === undefined) return undefined

    return projects.find((project) => project.key === key)
}

export function project_position(sections: ProjectSections, key: ProjectKey): number | undefined {
    assert(key.length > 0)
    assert(sections.active.length + sections.inactive.length <= PROJECT_COUNT_MAX)

    const active = sections.active.findIndex((project) => project.key === key)

    if (active !== -1) return active

    const inactive = sections.inactive.findIndex((project) => project.key === key)

    if (inactive === -1) return undefined

    const position = sections.active.length + inactive

    assert(position < PROJECT_COUNT_MAX)

    return position
}

export function project_sections(
    projects: readonly Project[],
    counts: ReadonlyMap<ProjectKey, number>,
): ProjectSections {
    assert(projects.length <= PROJECT_COUNT_MAX)
    assert(counts.size <= PROJECT_COUNT_MAX)

    const active = projects.filter((project) => is_project_active(counts, project.key))
    const inactive = projects.filter((project) => !is_project_active(counts, project.key))

    assert(active.length + inactive.length === projects.length)

    return { active, inactive }
}

function is_project_active(counts: ReadonlyMap<ProjectKey, number>, key: ProjectKey): boolean {
    assert(counts.size <= PROJECT_COUNT_MAX)
    assert(key.length > 0)

    const count = counts.get(key) ?? 0

    assert(Number.isSafeInteger(count))
    assert(count >= 0)

    return count > 0
}
