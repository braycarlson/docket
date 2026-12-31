import { assert } from '../lib/assert'
import { is_status_closed } from './issue'
import { ISSUE_COUNT_MAX, ISSUE_LABEL_COUNT_MAX, LABEL_COUNT_MAX } from './limits'
import type { Issue, Label, LabelHue, LabelName, ProjectKey } from './issue'


export interface LabelSections {
    readonly active: readonly Label[]
    readonly inactive: readonly Label[]
}


export function is_issue_labeled(issue: Issue, label: LabelName | undefined): boolean {
    assert(issue.labels.length <= ISSUE_LABEL_COUNT_MAX)
    assert(label === undefined || label.length > 0)

    if (label === undefined) return true

    return issue.labels.includes(label)
}

export function issues_labeled(
    issues: readonly Issue[],
    label: LabelName | undefined,
): readonly Issue[] {
    assert(issues.length <= ISSUE_COUNT_MAX)
    assert(label === undefined || label.length > 0)

    if (label === undefined) return issues

    return issues.filter((issue) => is_issue_labeled(issue, label))
}

export function label_counts(
    issues: readonly Issue[],
    project: ProjectKey | undefined,
): ReadonlyMap<LabelName, number> {
    assert(issues.length <= ISSUE_COUNT_MAX)
    assert(project === undefined || project.length > 0)

    const names = issues
        .filter((issue) => is_issue_counted(issue, project))
        .flatMap((issue) => issue.labels)

    const counts = new Map<LabelName, number>()

    for (let index = 0; index < names.length; index += 1) {
        const name = names[index]

        assert(name !== undefined)

        counts.set(name, (counts.get(name) ?? 0) + 1)
    }

    assert(counts.size <= LABEL_COUNT_MAX)

    return counts
}

export function label_find(
    labels: readonly Label[],
    name: LabelName | undefined,
): Label | undefined {
    assert(labels.length <= LABEL_COUNT_MAX)
    assert(name === undefined || name.length > 0)

    if (name === undefined) return undefined

    return labels.find((label) => label.name === name)
}

export function label_hues(labels: readonly Label[]): ReadonlyMap<LabelName, LabelHue> {
    assert(labels.length <= LABEL_COUNT_MAX)
    assert(labels.every((label) => label.name.length > 0))

    return new Map(labels.map((label) => [label.name, label.hue]))
}

export function label_sections(
    labels: readonly Label[],
    counts: ReadonlyMap<LabelName, number>,
    used: ReadonlySet<LabelName>,
): LabelSections {
    assert(labels.length <= LABEL_COUNT_MAX)
    assert(counts.size <= used.size)

    const sorted = labels_sorted(labels)
    const active = sorted.filter((label) => counts.has(label.name) || !used.has(label.name))
    const inactive = sorted.filter((label) => !active.includes(label))

    assert(active.length + inactive.length === labels.length)

    return { active, inactive }
}

export function labels_inactive_visible(
    sections: LabelSections,
    current: LabelName | undefined,
    is_collapsed: boolean,
): readonly Label[] {
    assert(sections.inactive.length <= LABEL_COUNT_MAX)
    assert(current === undefined || current.length > 0)

    if (!is_collapsed) return sections.inactive

    return sections.inactive.filter((label) => label.name === current)
}

export function labels_sorted(labels: readonly Label[]): readonly Label[] {
    assert(labels.length <= LABEL_COUNT_MAX)
    assert(labels.every((label) => label.name.length > 0))

    return labels.toSorted((left, right) => left.name.localeCompare(right.name))
}

export function labels_used(issues: readonly Issue[]): ReadonlySet<LabelName> {
    assert(issues.length <= ISSUE_COUNT_MAX)

    const used = new Set(issues.flatMap((issue) => issue.labels))

    assert(used.size <= LABEL_COUNT_MAX)

    return used
}

function is_issue_counted(issue: Issue, project: ProjectKey | undefined): boolean {
    assert(issue.key.length > 0)
    assert(project === undefined || project.length > 0)

    if (is_status_closed(issue.status)) return false
    if (project === undefined) return true

    return issue.project === project
}
