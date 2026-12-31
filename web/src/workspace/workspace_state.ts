import { GROUP_PAGE_LENGTH, groups_shown_initial } from '../domain/issue_order'
import { PROJECT_COUNT_MAX } from '../domain/limits'
import { assert } from '../lib/assert'
import type {
    Issue,
    IssueKey,
    Label,
    LabelName,
    Project,
    ProjectKey,
    Status,
} from '../domain/issue'
import type { IssueDetail } from '../tracker/tracker'
import type { Route } from './router'


export type DialogKind =
    | 'create'
    | 'help'
    | 'label'
    | 'label_delete'
    | 'project'
    | 'project_delete'

export type PickerKind =
    | 'blockers'
    | 'estimate'
    | 'labels'
    | 'palette'
    | 'parent'
    | 'priority'
    | 'status'

export interface PickerAnchor {
    readonly left: number
    readonly top: number
}

export interface PickerState {
    readonly anchor: PickerAnchor | undefined
    highlight: number
    readonly issue: IssueKey | undefined
    readonly kind: PickerKind
    query: string
}

export interface PickerRequest {
    readonly anchor: PickerAnchor | undefined
    readonly issue: IssueKey | undefined
    readonly kind: PickerKind
}

export interface StateOptions {
    readonly groups_collapsed: readonly Status[]
    readonly now_ms: number
    readonly route: Route
}

export interface WorkspaceState {
    detail: IssueDetail | undefined
    dialog: DialogKind | undefined
    filter: string
    groups_collapsed: Status[]
    groups_shown: Record<Status, number>
    is_open: boolean
    is_ready: boolean
    issue_selected: IssueKey | undefined
    issues: Issue[]
    label: LabelName | undefined
    labels: Label[]
    now_ms: number
    picker: PickerState | undefined
    project: ProjectKey | undefined
    projects: Project[]
    toast: string | undefined
}

export type StatePatch = {
    readonly [Field in keyof WorkspaceState]?: Readonly<WorkspaceState[Field]>
}


export function dialog_target(kind: DialogKind, project_count: number): DialogKind {
    assert(project_count >= 0)
    assert(project_count <= PROJECT_COUNT_MAX)

    if (kind !== 'create') return kind
    if (project_count > 0) return kind

    return 'project'
}

export function state_initial(options: StateOptions): WorkspaceState {
    assert(Number.isSafeInteger(options.now_ms))
    assert(options.now_ms > 0)
    assert(options.route.project === undefined || options.route.project.length > 0)

    return {
        detail: undefined,
        dialog: undefined,
        filter: '',
        groups_collapsed: [...options.groups_collapsed],
        groups_shown: groups_shown_initial(GROUP_PAGE_LENGTH),
        is_open: false,
        is_ready: false,
        issue_selected: undefined,
        issues: [],
        label: options.route.label,
        labels: [],
        now_ms: options.now_ms,
        picker: undefined,
        project: options.route.project,
        projects: [],
        toast: undefined,
    }
}
