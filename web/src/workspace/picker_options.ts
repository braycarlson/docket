import { estimate_format, estimate_parse, ESTIMATE_PRESETS_MINUTES } from '../domain/estimate'
import {
    PRIORITIES,
    PRIORITY_TITLES,
    STATUS_TITLES,
    STATUSES,
} from '../domain/issue'
import { labels_sorted } from '../domain/label_order'
import {
    INPUT_LENGTH_MAX,
    ISSUE_COUNT_MAX,
    LABEL_COUNT_MAX,
    PROJECT_COUNT_MAX,
    SEARCH_RESULT_COUNT_MAX,
} from '../domain/limits'
import { is_query_match, query_parse } from '../domain/search_query'
import { is_label_name } from '../domain/text_rules'
import { assert, unreachable } from '../lib/assert'
import type {
    Issue,
    IssueKey,
    Label,
    LabelHue,
    LabelName,
    Priority,
    Project,
    ProjectKey,
    Status,
} from '../domain/issue'
import type { SearchQuery } from '../domain/search_query'
import type { PickerKind } from './workspace_state'


export type PaletteAction =
    | 'create'
    | 'help'
    | 'label'
    | 'label_delete'
    | 'project'
    | 'project_delete'

export type PickerIconPlain = 'action' | 'estimate' | 'none' | 'project'

export type PickerIcon =
    | {
        readonly hue: LabelHue
        readonly kind: 'label'
    }
    | {
        readonly kind: PickerIconPlain
    }
    | {
        readonly kind: 'issue' | 'status'
        readonly status: Status
    }
    | {
        readonly kind: 'priority'
        readonly priority: Priority
    }

export type PickerValue =
    | {
        readonly action: PaletteAction
        readonly kind: 'action'
    }
    | {
        readonly key: IssueKey | undefined
        readonly kind: 'issue'
    }
    | {
        readonly key: ProjectKey | undefined
        readonly kind: 'project'
    }
    | {
        readonly kind: 'estimate'
        readonly minutes: number | undefined
    }
    | {
        readonly kind: 'label'
        readonly name: LabelName
    }
    | {
        readonly kind: 'label_new'
        readonly name: string
    }
    | {
        readonly kind: 'label_open'
        readonly name: LabelName
    }
    | {
        readonly kind: 'priority'
        readonly priority: Priority
    }
    | {
        readonly kind: 'status'
        readonly status: Status
    }

export interface PickerContext {
    readonly issue: Issue | undefined
    readonly issues: readonly Issue[]
    readonly kind: PickerKind
    readonly label: LabelName | undefined
    readonly labels: readonly Label[]
    readonly project: ProjectKey | undefined
    readonly projects: readonly Project[]
    readonly query: string
}

export interface PickerOption {
    readonly hint: string
    readonly icon: PickerIcon
    readonly id: string
    readonly is_checked: boolean
    readonly label: string
    readonly value: PickerValue
}


const PALETTE_ACTIONS: readonly (readonly [PaletteAction, string])[] = Object.freeze([
    ['create', 'Create issue'],
    ['project', 'Create project'],
    ['label', 'Create label'],
    ['help', 'Show keyboard shortcuts'],
])

const PRIORITY_HINTS: Readonly<Record<Priority, string>> = Object.freeze({
    high: '2',
    low: '4',
    medium: '3',
    none: '0',
    urgent: '1',
})


export function picker_options(context: PickerContext): readonly PickerOption[] {
    assert(context.query.length <= INPUT_LENGTH_MAX)
    assert(context.issues.length <= ISSUE_COUNT_MAX)
    assert(context.labels.length <= LABEL_COUNT_MAX)

    const options = picker_options_all(context)
    const query = query_parse(context.query)
    const labels = labels_excludable(context.issues, query)

    const matching = options.filter((option) => is_query_match(
        query,
        [option.label],
        option_labels(option, labels),
    ))

    return [...matching.slice(0, SEARCH_RESULT_COUNT_MAX), ...picker_options_extra(context)]
}

export function picker_title(kind: PickerKind): string {
    assert(kind.length > 0)
    assert(STATUSES.length > 0)

    switch (kind) {
        case 'blockers': {
            return 'Blocked by'
        }

        case 'estimate': {
            return 'Estimate'
        }

        case 'labels': {
            return 'Labels'
        }

        case 'palette': {
            return 'Go to or run'
        }

        case 'parent': {
            return 'Parent issue'
        }

        case 'priority': {
            return 'Priority'
        }

        case 'status': {
            return 'Status'
        }

        default: {
            return unreachable(kind)
        }
    }
}

function is_descendant(issues: readonly Issue[], candidate: Issue, ancestor: IssueKey): boolean {
    assert(issues.length <= ISSUE_COUNT_MAX)
    assert(candidate.key.length > 0)
    assert(ancestor.length > 0)

    const parents = new Map(issues.map((issue) => [issue.key, issue.parent]))
    let current: IssueKey | undefined = candidate.key

    for (let depth = 0; depth <= issues.length; depth += 1) {
        if (current === undefined) return false
        if (current === ancestor) return true

        current = parents.get(current)
    }

    return false
}

function labels_excludable(
    issues: readonly Issue[],
    query: SearchQuery,
): ReadonlyMap<IssueKey, readonly LabelName[]> {
    assert(issues.length <= ISSUE_COUNT_MAX)
    assert(query.excluded.length <= INPUT_LENGTH_MAX)

    if (query.excluded.length === 0) return new Map()

    return new Map(issues.map((issue) => [issue.key, issue.labels]))
}

function option_action(action: PaletteAction, label: string): PickerOption {
    assert(action.length > 0)
    assert(label.length > 0)

    return {
        hint: '',
        icon: { kind: 'action' },
        id: `action:${action}`,
        is_checked: false,
        label,
        value: { action, kind: 'action' },
    }
}

function option_issue(issue: Issue, is_checked: boolean): PickerOption {
    assert(issue.key.length > 0)
    assert(issue.title.length > 0)

    return {
        hint: '',
        icon: { kind: 'issue', status: issue.status },
        id: `issue:${issue.key}`,
        is_checked,
        label: `${issue.key} ${issue.title}`,
        value: { key: issue.key, kind: 'issue' },
    }
}

function option_labels(
    option: PickerOption,
    labels: ReadonlyMap<IssueKey, readonly LabelName[]>,
): readonly LabelName[] {
    assert(option.id.length > 0)
    assert(option.label.length > 0)
    assert(labels.size <= ISSUE_COUNT_MAX)

    if (option.value.kind !== 'issue') return []
    if (option.value.key === undefined) return []

    return labels.get(option.value.key) ?? []
}

function options_blockers(context: PickerContext): PickerOption[] {
    assert(context.issue !== undefined)
    assert(context.issues.length <= ISSUE_COUNT_MAX)

    const { issue } = context

    return context.issues
        .filter((candidate) => candidate.key !== issue.key)
        .map((candidate) => option_issue(candidate, issue.blocked_by.includes(candidate.key)))
}

function options_estimate(context: PickerContext): PickerOption[] {
    assert(context.issue !== undefined)
    assert(ESTIMATE_PRESETS_MINUTES.length > 0)

    const current = context.issue.estimate_minutes

    const presets = ESTIMATE_PRESETS_MINUTES.map((minutes) => ({
        hint: '',
        icon: { kind: 'estimate' } as const,
        id: `estimate:${String(minutes)}`,
        is_checked: minutes === current,
        label: estimate_format(minutes),
        value: { kind: 'estimate', minutes } as const,
    }))

    const clear: PickerOption = {
        hint: '',
        icon: { kind: 'none' },
        id: 'estimate:none',
        is_checked: current === undefined,
        label: 'No estimate',
        value: { kind: 'estimate', minutes: undefined },
    }

    return [...presets, clear]
}

function options_labels(context: PickerContext): PickerOption[] {
    assert(context.issue !== undefined)
    assert(context.labels.length <= LABEL_COUNT_MAX)

    const { issue } = context

    return labels_sorted(context.labels).map((label) => ({
        hint: '',
        icon: { hue: label.hue, kind: 'label' },
        id: `label:${label.name}`,
        is_checked: issue.labels.includes(label.name),
        label: label.name,
        value: { kind: 'label', name: label.name },
    }))
}

function options_palette(context: PickerContext): PickerOption[] {
    assert(context.projects.length <= PROJECT_COUNT_MAX)
    assert(context.issues.length <= ISSUE_COUNT_MAX)
    assert(context.labels.length <= LABEL_COUNT_MAX)

    const actions = PALETTE_ACTIONS.map(([action, label]) => option_action(action, label))

    const project_deletion = context.projects
        .filter((project) => project.key === context.project)
        .map((project) => option_action('project_delete', `Delete ${project.name}`))

    const label_deletion = context.labels
        .filter((label) => label.name === context.label)
        .map((label) => option_action('label_delete', `Delete label ${label.name}`))

    const projects = context.projects.map((project) => ({
        hint: '',
        icon: { kind: 'project' } as const,
        id: `project:${project.key}`,
        is_checked: false,
        label: `Go to ${project.name}`,
        value: { key: project.key, kind: 'project' } as const,
    }))

    const labels = labels_sorted(context.labels).map((label) => ({
        hint: '',
        icon: { hue: label.hue, kind: 'label' } as const,
        id: `label:${label.name}`,
        is_checked: false,
        label: `Go to label ${label.name}`,
        value: { kind: 'label_open', name: label.name } as const,
    }))

    const issues = context.issues.map((issue) => option_issue(issue, false))

    return [...actions, ...project_deletion, ...label_deletion, ...projects, ...labels, ...issues]
}

function options_parent(context: PickerContext): PickerOption[] {
    assert(context.issue !== undefined)
    assert(context.issues.length <= ISSUE_COUNT_MAX)

    const { issue, issues } = context

    const candidates = issues.filter((candidate) => {
        if (candidate.project !== issue.project) return false

        return !is_descendant(issues, candidate, issue.key)
    })

    const clear: PickerOption = {
        hint: '',
        icon: { kind: 'none' },
        id: 'issue:none',
        is_checked: issue.parent === undefined,
        label: 'No parent',
        value: { key: undefined, kind: 'issue' },
    }

    const { parent } = issue
    const parents = candidates.map((candidate) => option_issue(candidate, candidate.key === parent))

    return [clear, ...parents]
}

function options_priority(context: PickerContext): PickerOption[] {
    assert(context.issue !== undefined)
    assert(PRIORITIES.length === Object.keys(PRIORITY_HINTS).length)

    const current = context.issue.priority

    return PRIORITIES.map((priority) => ({
        hint: PRIORITY_HINTS[priority],
        icon: { kind: 'priority', priority },
        id: `priority:${priority}`,
        is_checked: priority === current,
        label: PRIORITY_TITLES[priority],
        value: { kind: 'priority', priority },
    }))
}

function options_status(context: PickerContext): PickerOption[] {
    assert(context.issue !== undefined)
    assert(STATUSES.length === Object.keys(STATUS_TITLES).length)

    const current = context.issue.status

    return STATUSES.map((status, index) => ({
        hint: String(index + 1),
        icon: { kind: 'status', status },
        id: `status:${status}`,
        is_checked: status === current,
        label: STATUS_TITLES[status],
        value: { kind: 'status', status },
    }))
}

function picker_options_all(context: PickerContext): PickerOption[] {
    assert(context.kind.length > 0)
    assert(context.labels.length <= LABEL_COUNT_MAX)

    switch (context.kind) {
        case 'blockers': {
            return options_blockers(context)
        }

        case 'estimate': {
            return options_estimate(context)
        }

        case 'labels': {
            return options_labels(context)
        }

        case 'palette': {
            return options_palette(context)
        }

        case 'parent': {
            return options_parent(context)
        }

        case 'priority': {
            return options_priority(context)
        }

        case 'status': {
            return options_status(context)
        }

        default: {
            return unreachable(context.kind)
        }
    }
}

function picker_options_extra(context: PickerContext): PickerOption[] {
    assert(context.query.length <= INPUT_LENGTH_MAX)
    assert(context.labels.length <= LABEL_COUNT_MAX)

    const query = context.query.trim()

    if (query.length === 0) return []

    if (context.kind === 'estimate') {
        const minutes = estimate_parse(query)

        if (minutes === undefined) return []

        const label = `Set ${estimate_format(minutes)}`

        const custom: PickerOption = {
            hint: '',
            icon: { kind: 'estimate' },
            id: 'estimate:custom',
            is_checked: false,
            label,
            value: { kind: 'estimate', minutes },
        }

        return [custom]
    }

    if (context.kind !== 'labels') return []
    if (!is_label_name(query)) return []
    if (context.labels.some((label) => label.name === query)) return []

    const label = `Create label ${query}`

    const created: PickerOption = {
        hint: '',
        icon: { kind: 'action' },
        id: 'label:new',
        is_checked: false,
        label,
        value: { kind: 'label_new', name: query },
    }

    return [created]
}
