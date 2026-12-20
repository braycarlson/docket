import type {
    Comment,
    Issue,
    IssueEvent,
    IssueKey,
    Label,
    LabelName,
    Priority,
    Project,
    ProjectKey,
    Status,
} from '../domain/issue'
import type { TextField } from '../domain/text_rules'


declare const brand: unique symbol

export type ListenerID = number & { readonly [brand]: 'listener_id' }

export type ProblemField =
    | TextField
    | 'blocked_by'
    | 'estimate'
    | 'issue'
    | 'labels'
    | 'parent'
    | 'project'
    | 'project_key'

export interface TrackerProblem {
    readonly field: ProblemField
    readonly message: string
}

export interface TrackerFailure {
    readonly ok: false
    readonly problem: TrackerProblem
}

export interface TrackerSuccess<Value> {
    readonly ok: true
    readonly value: Value
}

export type TrackerResult<Value> = TrackerFailure | TrackerSuccess<Value>

export type IssueChange =
    | {
        readonly field: 'blocked_by'
        readonly value: readonly IssueKey[]
    }
    | {
        readonly field: 'description'
        readonly value: string
    }
    | {
        readonly field: 'estimate_minutes'
        readonly value: number | undefined
    }
    | {
        readonly field: 'labels'
        readonly value: readonly LabelName[]
    }
    | {
        readonly field: 'parent'
        readonly value: IssueKey | undefined
    }
    | {
        readonly field: 'priority'
        readonly value: Priority
    }
    | {
        readonly field: 'status'
        readonly value: Status
    }
    | {
        readonly field: 'title'
        readonly value: string
    }

export type TrackerChange =
    | {
        readonly comment: Comment
        readonly kind: 'comment_added'
        readonly sequence: number
    }
    | {
        readonly issue: Issue
        readonly kind: 'issue_saved'
        readonly sequence: number
    }
    | {
        readonly key: IssueKey
        readonly kind: 'issue_deleted'
        readonly sequence: number
    }
    | {
        readonly kind: 'label_deleted'
        readonly name: LabelName
        readonly sequence: number
    }
    | {
        readonly kind: 'label_saved'
        readonly label: Label
        readonly sequence: number
    }
    | {
        readonly key: ProjectKey
        readonly kind: 'project_deleted'
        readonly sequence: number
    }
    | {
        readonly kind: 'project_saved'
        readonly project: Project
        readonly sequence: number
    }

export interface IssueDetail {
    readonly comments: readonly Comment[]
    readonly events: readonly IssueEvent[]
    readonly issue: Issue
}

export interface IssueDraft {
    readonly blocked_by: readonly IssueKey[]
    readonly description: string
    readonly estimate_minutes: number | undefined
    readonly labels: readonly LabelName[]
    readonly parent: IssueKey | undefined
    readonly priority: Priority
    readonly project: ProjectKey
    readonly status: Status
    readonly title: string
}

export interface ProjectDraft {
    readonly key: string
    readonly name: string
}

export interface Snapshot {
    readonly issues: readonly Issue[]
    readonly labels: readonly Label[]
    readonly projects: readonly Project[]
    readonly sequence: number
}

export interface TrackerListener {
    readonly tracker_changed: (change: TrackerChange) => void
    readonly tracker_reset: () => void
}

export interface Tracker {
    readonly comment_add: (key: IssueKey, body: string) => Promise<TrackerResult<Comment>>
    readonly issue_change: (key: IssueKey, change: IssueChange) => Promise<TrackerResult<Issue>>
    readonly issue_create: (draft: IssueDraft) => Promise<TrackerResult<Issue>>
    readonly issue_delete: (key: IssueKey) => Promise<TrackerResult<IssueKey>>
    readonly issue_detail: (key: IssueKey) => Promise<TrackerResult<IssueDetail>>
    readonly label_create: (name: string) => Promise<TrackerResult<Label>>
    readonly label_delete: (name: LabelName) => Promise<TrackerResult<LabelName>>
    readonly listen: (listener: TrackerListener) => ListenerID
    readonly project_create: (draft: ProjectDraft) => Promise<TrackerResult<Project>>
    readonly project_delete: (key: ProjectKey) => Promise<TrackerResult<ProjectKey>>
    readonly project_rename: (key: ProjectKey, name: string) => Promise<TrackerResult<Project>>
    readonly snapshot: () => Promise<TrackerResult<Snapshot>>
    readonly unlisten: (id: ListenerID) => void
}
