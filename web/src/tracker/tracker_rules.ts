import { is_estimate_valid } from '../domain/estimate'
import {
    ISSUE_BLOCKER_COUNT_MAX,
    ISSUE_COUNT_MAX,
    ISSUE_LABEL_COUNT_MAX,
    LABEL_COUNT_MAX,
    PARENT_DEPTH_MAX,
    PROJECT_COUNT_MAX,
} from '../domain/limits'
import { description_check, TEXT_UNITS_MAX, title_check } from '../domain/text_rules'
import { assert, fail, unreachable } from '../lib/assert'
import type { Issue, IssueKey, Label, LabelName, Project, ProjectKey } from '../domain/issue'
import type {
    IssueChange,
    IssueDraft,
    ProblemField,
    TrackerFailure,
    TrackerProblem,
    TrackerSuccess,
} from './tracker'


export interface BlockersRequest {
    readonly blockers: readonly IssueKey[]
    readonly self: IssueKey | undefined
}

export interface ParentRequest {
    readonly parent: IssueKey | undefined
    readonly project: ProjectKey
    readonly self: IssueKey | undefined
}

type TextInputField = 'comment' | 'description' | 'label' | 'project_key' | 'project_name' | 'title'

export interface TextInput {
    readonly field: TextInputField
    readonly text: string
}

export interface TrackerState {
    readonly issues: ReadonlyMap<IssueKey, Issue>
    readonly labels: readonly Label[]
    readonly projects: readonly Project[]
}


const PROBLEM_COUNT_MAX = 8
const TEXT_INPUT_COUNT_MAX = 2

const TEXT_INPUT_NAMES: Readonly<Record<TextInputField, string>> = Object.freeze({
    comment: 'Comment',
    description: 'Description',
    label: 'Label',
    project_key: 'Project key',
    project_name: 'Project name',
    title: 'Title',
})


export function blockers_problem(
    state: TrackerState,
    request: BlockersRequest,
): TrackerProblem | undefined {
    assert(state.issues.size <= ISSUE_COUNT_MAX)
    assert(request.blockers.length <= ISSUE_COUNT_MAX)
    assert(request.self === undefined || state.issues.has(request.self))

    const { blockers, self } = request

    if (blockers.length > ISSUE_BLOCKER_COUNT_MAX) {
        const limit = String(ISSUE_BLOCKER_COUNT_MAX)

        return problem('blocked_by', `An issue lists at most ${limit} blockers.`)
    }

    const unique = new Set(blockers)

    if (unique.size !== blockers.length) return problem('blocked_by', 'Blockers repeat an issue.')

    const missing = blockers_missing(state.issues, self, blockers)

    if (missing !== undefined) return missing
    if (self === undefined) return undefined
    if (!is_blocking_reachable(state.issues, blockers, self)) return undefined

    return problem('blocked_by', `Those blockers would make ${self} block itself.`)
}

export function change_problem(
    state: TrackerState,
    issue: Issue,
    change: IssueChange,
): TrackerProblem | undefined {
    assert(state.issues.get(issue.key) === issue)
    assert(state.labels.length <= LABEL_COUNT_MAX)

    switch (change.field) {
        case 'blocked_by': {
            return blockers_problem(state, { blockers: change.value, self: issue.key })
        }

        case 'description': {
            return description_check(change.value)
        }

        case 'estimate_minutes': {
            return estimate_problem(change.value)
        }

        case 'labels': {
            return labels_problem(state.labels, change.value)
        }

        case 'parent': {
            const request = { parent: change.value, project: issue.project, self: issue.key }

            return parent_problem(state, request)
        }

        case 'priority': {
            return undefined
        }

        case 'status': {
            return undefined
        }

        case 'title': {
            return title_check(change.value)
        }

        default: {
            return unreachable(change)
        }
    }
}

export function change_inputs(change: IssueChange): readonly TextInput[] {
    assert(change.field.length > 0)

    switch (change.field) {
        case 'description': {
            assert(change.value.length <= TEXT_UNITS_MAX)

            return [{ field: 'description', text: change.value }]
        }

        case 'title': {
            assert(change.value.length <= TEXT_UNITS_MAX)

            return [{ field: 'title', text: change.value }]
        }

        case 'blocked_by': {
            return []
        }

        case 'estimate_minutes': {
            return []
        }

        case 'labels': {
            return []
        }

        case 'parent': {
            return []
        }

        case 'priority': {
            return []
        }

        case 'status': {
            return []
        }

        default: {
            return unreachable(change)
        }
    }
}

export function draft_inputs(draft: IssueDraft): readonly TextInput[] {
    assert(draft.project.length > 0)
    assert(draft.title.length <= TEXT_UNITS_MAX)

    return [
        { field: 'title', text: draft.title },
        { field: 'description', text: draft.description },
    ]
}

export function draft_problem(state: TrackerState, draft: IssueDraft): TrackerProblem | undefined {
    assert(state.issues.size <= ISSUE_COUNT_MAX)
    assert(state.projects.length <= PROJECT_COUNT_MAX)

    const project = state.projects.find((candidate) => candidate.key === draft.project)

    if (project === undefined) return problem('project', `Project ${draft.project} does not exist.`)

    if (state.issues.size >= ISSUE_COUNT_MAX) {
        return problem('issue', `The tracker holds ${String(ISSUE_COUNT_MAX)} issues, its limit.`)
    }

    return problem_first([
        title_check(draft.title),
        description_check(draft.description),
        estimate_problem(draft.estimate_minutes),
        labels_problem(state.labels, draft.labels),
        parent_problem(state, { parent: draft.parent, project: draft.project, self: undefined }),
        blockers_problem(state, { blockers: draft.blocked_by, self: undefined }),
    ])
}

export function encoding_problem(inputs: readonly TextInput[]): TrackerProblem | undefined {
    assert(inputs.length <= TEXT_INPUT_COUNT_MAX)
    assert(inputs.every((input) => input.text.length <= TEXT_UNITS_MAX))

    const broken = inputs.find((input) => !input.text.isWellFormed())

    if (broken === undefined) return undefined

    const name = TEXT_INPUT_NAMES[broken.field]

    return problem(broken.field, `${name} has a broken character; remove it.`)
}

export function estimate_problem(minutes: number | undefined): TrackerProblem | undefined {
    assert(minutes === undefined || !Number.isNaN(minutes))

    if (minutes === undefined) return undefined

    assert(Number.isFinite(minutes))

    if (is_estimate_valid(minutes)) return undefined

    return problem('estimate', 'Estimate is a whole number of quarter hours, up to 1,000 hours.')
}

export function is_blocking_reachable(
    issues: ReadonlyMap<IssueKey, Issue>,
    starts: readonly IssueKey[],
    target: IssueKey,
): boolean {
    assert(issues.size <= ISSUE_COUNT_MAX)
    assert(starts.length <= ISSUE_BLOCKER_COUNT_MAX)

    const queue: IssueKey[] = [...starts]
    const visited = new Set<IssueKey>()
    const queue_length_max = starts.length + issues.size * ISSUE_BLOCKER_COUNT_MAX

    for (let index = 0; index < queue.length; index += 1) {
        assert(queue.length <= queue_length_max)

        const key = queue[index]

        assert(key !== undefined)

        if (key === target) return true

        if (!visited.has(key)) {
            const blockers = issues.get(key)?.blocked_by ?? []

            visited.add(key)
            queue.push(...blockers)
        }
    }

    return false
}

export function labels_problem(
    labels: readonly Label[],
    names: readonly LabelName[],
): TrackerProblem | undefined {
    assert(labels.length <= LABEL_COUNT_MAX)
    assert(names.length <= LABEL_COUNT_MAX)

    if (names.length > ISSUE_LABEL_COUNT_MAX) {
        const limit = String(ISSUE_LABEL_COUNT_MAX)

        return problem('labels', `An issue carries at most ${limit} labels.`)
    }

    const unique = new Set(names)

    if (unique.size !== names.length) return problem('labels', 'Labels list a name twice.')

    for (let index = 0; index < names.length; index += 1) {
        const name = names[index]

        assert(name !== undefined)

        if (labels.every((label) => label.name !== name)) {
            return problem('labels', `Label ${name} does not exist.`)
        }
    }

    return undefined
}

export function parent_chain(issues: ReadonlyMap<IssueKey, Issue>, key: IssueKey): IssueKey[] {
    assert(issues.size <= ISSUE_COUNT_MAX)
    assert(issues.has(key))

    const chain: IssueKey[] = []
    let current = issues.get(key)

    for (let depth = 0; depth <= PARENT_DEPTH_MAX; depth += 1) {
        assert(current !== undefined)

        chain.push(current.key)

        if (current.parent === undefined) return chain

        current = issues.get(current.parent)
    }

    return fail(`the parent chain above ${key} is deeper than ${String(PARENT_DEPTH_MAX)}`)
}

export function parent_problem(
    state: TrackerState,
    request: ParentRequest,
): TrackerProblem | undefined {
    assert(state.issues.size <= ISSUE_COUNT_MAX)
    assert(request.project.length > 0)

    const { parent, project, self } = request

    if (parent === undefined) return undefined
    if (parent === self) return problem('parent', 'An issue cannot be its own parent.')

    const candidate = state.issues.get(parent)

    if (candidate === undefined) return problem('parent', `${parent} does not exist.`)
    if (candidate.project !== project) return problem('parent', `${parent} is in another project.`)

    const chain = parent_chain(state.issues, parent)

    if (self === undefined) return depth_problem(chain.length)
    if (chain.includes(self)) return problem('parent', `${parent} is already under ${self}.`)

    return depth_problem(chain.length + subtree_height(state.issues, self))
}

export function problem(field: ProblemField, message: string): TrackerProblem {
    assert(message.length > 0)
    assert(message.endsWith('.'))

    return { field, message }
}

export function result_failure(cause: TrackerProblem): TrackerFailure {
    assert(cause.message.length > 0)
    assert(cause.message.endsWith('.'))

    return { ok: false, problem: cause }
}

export function result_success<Value>(value: Value): TrackerSuccess<Value> {
    assert(value !== undefined)

    return { ok: true, value }
}

export function subtree_height(issues: ReadonlyMap<IssueKey, Issue>, key: IssueKey): number {
    assert(issues.size <= ISSUE_COUNT_MAX)
    assert(issues.has(key))

    const values = issues.values().toArray()
    let frontier = new Set<IssueKey>([key])

    for (let height = 0; height <= PARENT_DEPTH_MAX; height += 1) {
        const children = children_of(values, frontier)

        if (children.size === 0) {
            assert(height < issues.size)

            return height
        }

        frontier = children
    }

    return fail(`the issues under ${key} nest deeper than ${String(PARENT_DEPTH_MAX)}`)
}

function blockers_missing(
    issues: ReadonlyMap<IssueKey, Issue>,
    self: IssueKey | undefined,
    blockers: readonly IssueKey[],
): TrackerProblem | undefined {
    assert(issues.size <= ISSUE_COUNT_MAX)
    assert(blockers.length <= ISSUE_BLOCKER_COUNT_MAX)

    for (let index = 0; index < blockers.length; index += 1) {
        const blocker = blockers[index]

        assert(blocker !== undefined)

        if (blocker === self) return problem('blocked_by', 'An issue cannot block itself.')
        if (!issues.has(blocker)) return problem('blocked_by', `${blocker} does not exist.`)
    }

    return undefined
}

function children_of(issues: readonly Issue[], parents: ReadonlySet<IssueKey>): Set<IssueKey> {
    assert(issues.length <= ISSUE_COUNT_MAX)
    assert(parents.size <= issues.length)

    const children = new Set<IssueKey>()

    for (let index = 0; index < issues.length; index += 1) {
        const issue = issues[index]

        assert(issue !== undefined)

        if (issue.parent !== undefined) {
            if (parents.has(issue.parent)) children.add(issue.key)
        }
    }

    assert(children.size <= issues.length)

    return children
}

function depth_problem(depth: number): TrackerProblem | undefined {
    assert(Number.isSafeInteger(depth))
    assert(depth >= 1)

    if (depth <= PARENT_DEPTH_MAX) return undefined

    return problem('parent', `Issues nest at most ${String(PARENT_DEPTH_MAX)} levels deep.`)
}

function problem_first(
    problems: readonly (TrackerProblem | undefined)[],
): TrackerProblem | undefined {
    assert(problems.length > 0)
    assert(problems.length <= PROBLEM_COUNT_MAX)

    return problems.find((candidate) => candidate !== undefined)
}
