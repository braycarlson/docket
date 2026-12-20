import { createMemo, createStore, reconcile, snapshot } from 'solid-js'
import type { Accessor, StoreSetter } from 'solid-js'

import { STATUSES } from '../domain/issue'
import {
    GROUP_PAGE_LENGTH,
    group_rows,
    group_shown_reaching,
    is_issue_visible,
    issue_groups,
    issue_neighbor,
    issue_step_target,
} from '../domain/issue_order'
import {
    INPUT_LENGTH_MAX,
    ISSUE_COUNT_MAX,
    LABEL_COUNT_MAX,
    PROJECT_COUNT_MAX,
} from '../domain/limits'
import { project_counts, project_find, project_sections } from '../domain/project_order'
import { TEXT_UNITS_MAX } from '../domain/text_rules'
import { assert } from '../lib/assert'
import { change_apply, is_change_equal } from '../tracker/issue_change'
import { groups_collapsed_toggle } from './groups_collapsed'
import type {
    Issue,
    IssueKey,
    Label,
    LabelHue,
    LabelName,
    Project,
    ProjectKey,
    Status,
} from '../domain/issue'
import type { IssueGroup } from '../domain/issue_order'
import type { ProjectSections } from '../domain/project_order'
import type {
    IssueChange,
    IssueDetail,
    IssueDraft,
    ListenerID,
    ProjectDraft,
    Snapshot,
    Tracker,
    TrackerChange,
    TrackerListener,
    TrackerResult,
} from '../tracker/tracker'
import type { Router } from './router'


export type DialogKind = 'create' | 'help' | 'project' | 'project_delete'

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

interface GroupReach {
    readonly shown: number
    readonly status: Status
}

interface ListView {
    readonly collapsed: readonly Status[]
    readonly filter: string
    readonly project: ProjectKey | undefined
}

interface StateOptions {
    readonly groups_collapsed: readonly Status[]
    readonly now_ms: number
    readonly project: ProjectKey | undefined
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
    labels: Label[]
    now_ms: number
    picker: PickerState | undefined
    project: ProjectKey | undefined
    projects: Project[]
    toast: string | undefined
}


const TOAST_DURATION_MS = 4000


export class Workspace implements TrackerListener {
    #listener: ListenerID | undefined
    readonly #router: Router
    readonly #set_state: StoreSetter<WorkspaceState>
    #toast_timer: number | undefined
    readonly #tracker: Tracker
    public readonly groups: Accessor<readonly IssueGroup[]>
    public readonly issue_current: Accessor<Issue | undefined>
    public readonly issues_visible: Accessor<readonly Issue[]>
    public readonly label_hues: Accessor<ReadonlyMap<LabelName, LabelHue>>
    public readonly project_counts: Accessor<ReadonlyMap<ProjectKey, number>>
    public readonly project_sections: Accessor<ProjectSections>
    public readonly state: WorkspaceState

    public constructor(
        tracker: Tracker,
        router: Router,
        now_ms: number,
        groups_collapsed: readonly Status[],
    ) {
        assert(Number.isSafeInteger(now_ms))
        assert(now_ms > 0)
        assert(groups_collapsed.length <= STATUSES.length)

        const { project } = router.route()
        const initial = state_initial({ groups_collapsed, now_ms, project })
        const [state, set_state] = createStore<WorkspaceState>(initial)

        this.#router = router
        this.#set_state = set_state
        this.#tracker = tracker
        this.state = state
        const counts = createMemo(() => project_counts(state.issues))
        const groups = createMemo(() => issue_groups(state.issues, state.project, state.filter))

        this.groups = groups

        this.issues_visible = createMemo(() => issues_visible(
            groups(),
            state.groups_collapsed,
            state.groups_shown,
        ))

        this.issue_current = createMemo(() => issue_find(state.issues, state.issue_selected))
        this.label_hues = createMemo(() => label_hues(state.labels))
        this.project_counts = counts
        this.project_sections = createMemo(() => project_sections(state.projects, counts()))
    }

    async #comment_settle(pending: Promise<TrackerResult<unknown>>): Promise<boolean> {
        const result = await pending

        assert(this.state.is_ready)
        assert(result.ok || result.problem.message.length > 0)

        if (result.ok) return true

        this.toast_show(result.problem.message)

        return false
    }

    #detail_load(key: IssueKey): void {
        assert(key.length > 0)
        assert(this.state.is_ready)

        void this.#detail_settle(key, this.#tracker.issue_detail(key))
    }

    #detail_refresh(key: IssueKey): void {
        assert(key.length > 0)
        assert(this.state.is_ready)

        if (!this.state.is_open) return
        if (this.state.issue_selected !== key) return

        this.#detail_load(key)
    }

    async #detail_settle(
        key: IssueKey,
        pending: Promise<TrackerResult<IssueDetail>>,
    ): Promise<void> {
        const result = await pending

        assert(key.length > 0)
        assert(!result.ok || result.value.issue.key === key)

        if (!this.state.is_open) return
        if (this.state.issue_selected !== key) return

        if (!result.ok) {
            this.toast_show(result.problem.message)

            return
        }

        this.#set_state((draft) => {
            if (draft.detail === undefined) {
                draft.detail = result.value
            } else {
                reconcile(result.value, 'sequence')(draft.detail)
            }
        })
    }

    #group_reveal(key: IssueKey): void {
        assert(key.length > 0)
        assert(this.state.groups_collapsed.length <= STATUSES.length)

        const reach = group_reach(this.groups(), this.state.groups_shown, key)

        if (reach === undefined) return

        this.#set_state((draft) => {
            const index = draft.groups_collapsed.indexOf(reach.status)

            draft.groups_shown[reach.status] = reach.shown

            if (index !== -1) draft.groups_collapsed.splice(index, 1)
        })
    }

    async #issue_created(pending: Promise<TrackerResult<Issue>>): Promise<boolean> {
        const result = await pending

        assert(this.state.is_ready)
        assert(result.ok || result.problem.message.length > 0)

        if (!result.ok) {
            this.toast_show(result.problem.message)

            return false
        }

        const { key, project } = result.value
        const is_project_shown = this.state.project !== undefined

        this.#issue_put(result.value)
        this.#set_state((draft) => {
            draft.dialog = undefined
            draft.issue_selected = key

            if (draft.project !== undefined) draft.project = project
        })

        if (is_project_shown) this.#route_push(project)

        return true
    }

    #issue_put(issue: Issue): void {
        assert(issue.number >= 1)
        assert(this.state.issues.length <= ISSUE_COUNT_MAX)

        this.#set_state((draft) => {
            const target = draft.issues.find((candidate) => candidate.key === issue.key)

            if (target === undefined) {
                draft.issues.push(issue)
            } else {
                reconcile(issue, 'key')(target)
            }
        })
    }

    #issue_removed(key: IssueKey): void {
        assert(key.length > 0)
        assert(this.state.issues.length <= ISSUE_COUNT_MAX)

        this.#set_state((draft) => {
            const index = draft.issues.findIndex((issue) => issue.key === key)

            if (index !== -1) draft.issues.splice(index, 1)
            if (draft.issue_selected !== key) return

            draft.issue_selected = undefined
            draft.is_open = false
            draft.detail = undefined
        })
    }

    async #issue_settle(previous: Issue, pending: Promise<TrackerResult<Issue>>): Promise<void> {
        const result = await pending

        assert(previous.number >= 1)
        assert(!result.ok || result.value.key === previous.key)

        if (result.ok) {
            this.#issue_put(result.value)

            return
        }

        this.#issue_put(previous)
        this.toast_show(result.problem.message)
    }

    async #label_created(pending: Promise<TrackerResult<Label>>): Promise<LabelName | undefined> {
        const result = await pending

        assert(this.state.labels.length <= LABEL_COUNT_MAX)
        assert(result.ok || result.problem.message.length > 0)

        if (result.ok) {
            this.#label_put(result.value)

            return result.value.name
        }

        this.toast_show(result.problem.message)

        return undefined
    }

    #label_put(label: Label): void {
        assert(label.name.length > 0)
        assert(this.state.labels.length <= LABEL_COUNT_MAX)

        this.#set_state((draft) => {
            const target = draft.labels.find((candidate) => candidate.name === label.name)

            if (target === undefined) {
                draft.labels.push(label)
            } else {
                reconcile(label, 'name')(target)
            }
        })
    }

    #label_removed(name: LabelName): void {
        assert(name.length > 0)
        assert(this.state.labels.length <= LABEL_COUNT_MAX)

        this.#set_state((draft) => {
            const index = draft.labels.findIndex((label) => label.name === name)

            if (index !== -1) draft.labels.splice(index, 1)
        })
    }

    async #project_created(pending: Promise<TrackerResult<Project>>): Promise<boolean> {
        const result = await pending

        assert(this.state.projects.length <= PROJECT_COUNT_MAX)
        assert(result.ok || result.problem.message.length > 0)

        if (!result.ok) {
            this.toast_show(result.problem.message)

            return false
        }

        const { key } = result.value

        this.#project_put(result.value)
        this.#set_state((draft) => {
            draft.dialog = undefined
            draft.project = key
        })
        this.#route_push(key)

        return true
    }

    async #project_deleted(pending: Promise<TrackerResult<ProjectKey>>): Promise<boolean> {
        const result = await pending

        assert(this.state.projects.length <= PROJECT_COUNT_MAX)
        assert(result.ok || result.problem.message.length > 0)

        if (!result.ok) {
            this.toast_show(result.problem.message)

            return false
        }

        this.#project_removed(result.value)
        this.#set_state((draft) => {
            draft.dialog = undefined
        })

        return true
    }

    #project_put(project: Project): void {
        assert(project.key.length > 0)
        assert(this.state.projects.length <= PROJECT_COUNT_MAX)

        this.#set_state((draft) => {
            const target = draft.projects.find((candidate) => candidate.key === project.key)

            if (target === undefined) {
                draft.projects.push(project)
            } else {
                reconcile(project, 'key')(target)
            }
        })
    }

    #project_removed(key: ProjectKey): void {
        assert(key.length > 0)
        assert(this.state.projects.length <= PROJECT_COUNT_MAX)

        this.#set_state((draft) => {
            const selected = draft.issues.find((issue) => issue.key === draft.issue_selected)

            draft.issues = draft.issues.filter((issue) => issue.project !== key)
            draft.projects = draft.projects.filter((project) => project.key !== key)
            if (selected?.project !== key) return

            draft.issue_selected = undefined
            draft.is_open = false
            draft.detail = undefined
        })

        if (this.state.project !== key) return

        this.#project_show(undefined)
        this.#route_replace(undefined)
    }

    #project_show(key: ProjectKey | undefined): void {
        assert(key === undefined || key.length > 0)
        assert(this.state.is_ready)

        this.#set_state((draft) => {
            draft.project = key
            draft.filter = ''
            draft.is_open = false
            draft.detail = undefined
        })
    }

    #route_push(project: ProjectKey | undefined): void {
        assert(project === undefined || project.length > 0)
        assert(this.state.projects.length <= PROJECT_COUNT_MAX)

        const problem = this.#router.push({ project })

        if (problem !== undefined) this.toast_show(problem)
    }

    #route_replace(project: ProjectKey | undefined): void {
        assert(project === undefined || project.length > 0)
        assert(this.state.projects.length <= PROJECT_COUNT_MAX)

        const problem = this.#router.replace({ project })

        if (problem !== undefined) this.toast_show(problem)
    }

    #selection_keep(issue: Issue): void {
        assert(issue.key.length > 0)
        assert(this.state.groups_collapsed.length <= STATUSES.length)

        if (this.state.is_open) return
        if (this.state.issue_selected !== issue.key) return

        const view: ListView = {
            collapsed: this.state.groups_collapsed,
            filter: this.state.filter,
            project: this.state.project,
        }

        if (is_issue_listed(issue, view)) return

        const neighbor = issue_neighbor(this.issues_visible(), issue.key)

        this.#set_state((draft) => {
            draft.issue_selected = neighbor
        })
    }

    async #snapshot_settle(pending: Promise<TrackerResult<Snapshot>>): Promise<void> {
        const result = await pending

        assert(result.ok || result.problem.message.length > 0)
        assert(!result.ok || result.value.issues.length <= ISSUE_COUNT_MAX)

        if (!result.ok) {
            this.toast_show(result.problem.message)

            return
        }

        const loaded = result.value

        assert(loaded.projects.length <= PROJECT_COUNT_MAX)

        const project = project_find(loaded.projects, this.state.project)?.key

        this.#set_state((draft) => {
            reconcile([...loaded.issues], 'key')(draft.issues)
            reconcile([...loaded.labels], 'name')(draft.labels)
            reconcile([...loaded.projects], 'key')(draft.projects)
            draft.is_ready = true
            draft.project = project
        })
        this.#route_replace(project)
    }

    public async comment_add(key: IssueKey, body: string): Promise<boolean> {
        assert(body.length <= TEXT_UNITS_MAX)
        assert(this.state.is_ready)

        return this.#comment_settle(this.#tracker.comment_add(key, body))
    }

    public dialog_close(): void {
        assert(this.state.picker === undefined)
        assert(this.state.is_ready)

        this.#set_state((draft) => {
            draft.dialog = undefined
        })
    }

    public dialog_open(kind: DialogKind): void {
        assert(this.state.is_ready)
        assert(this.state.picker === undefined)

        const target = dialog_target(kind, this.state.projects.length)

        this.#set_state((draft) => {
            draft.dialog = target
        })
    }

    public filter_set(text: string): void {
        assert(text.length <= INPUT_LENGTH_MAX)
        assert(this.state.is_ready)

        this.#set_state((draft) => {
            draft.filter = text
        })
    }

    public group_more(status: Status): void {
        assert(this.state.is_ready)
        assert(this.state.groups_shown[status] <= ISSUE_COUNT_MAX)

        this.#set_state((draft) => {
            draft.groups_shown[status] += GROUP_PAGE_LENGTH
        })
    }

    public group_toggle(status: Status): readonly Status[] {
        assert(this.state.is_ready)
        assert(this.state.groups_collapsed.length <= this.groups().length)

        const collapsed = groups_collapsed_toggle(this.state.groups_collapsed, status)

        this.#set_state((draft) => {
            draft.groups_collapsed = [...collapsed]
        })

        return collapsed
    }

    public issue_change(key: IssueKey, change: IssueChange): void {
        assert(this.state.is_ready)
        assert(this.state.issues.length <= ISSUE_COUNT_MAX)

        const current = issue_find(this.state.issues, key)

        assert(current !== undefined, `${key} is not in the workspace`)

        const previous = snapshot(current)

        if (is_change_equal(previous, change)) return

        const at_ms = Math.max(this.state.now_ms, previous.updated_ms)
        const issue_new = change_apply(previous, change, at_ms)

        this.#selection_keep(issue_new)
        this.#issue_put(issue_new)
        void this.#issue_settle(previous, this.#tracker.issue_change(key, change))
    }

    public issue_close(): void {
        assert(this.state.is_ready)
        assert(this.state.picker === undefined)

        this.#set_state((draft) => {
            draft.is_open = false
            draft.detail = undefined
        })
    }

    public async issue_create(draft: IssueDraft): Promise<boolean> {
        assert(this.state.is_ready)
        assert(this.state.issues.length < ISSUE_COUNT_MAX)

        return this.#issue_created(this.#tracker.issue_create(draft))
    }

    public issue_open(key: IssueKey): void {
        assert(this.state.is_ready)
        assert(issue_find(this.state.issues, key) !== undefined)

        this.#set_state((draft) => {
            draft.issue_selected = key
            draft.is_open = true
            draft.detail = undefined
        })

        this.#group_reveal(key)

        this.#detail_load(key)
    }

    public issue_select(key: IssueKey): void {
        assert(this.state.is_ready)
        assert(issue_find(this.state.issues, key) !== undefined)

        if (this.state.is_open) {
            this.issue_open(key)

            return
        }

        this.#set_state((draft) => {
            draft.issue_selected = key
        })

        this.#group_reveal(key)
    }

    public issue_step(step: number): void {
        assert(Number.isSafeInteger(step))
        assert(Math.abs(step) <= ISSUE_COUNT_MAX)

        const key = issue_step_target(this.issues_visible(), this.state.issue_selected, step)

        if (key !== undefined) this.issue_select(key)
    }

    public issue_toggle(key: IssueKey): void {
        assert(this.state.is_ready)
        assert(this.state.picker === undefined)

        if (this.state.issue_selected !== key) {
            this.issue_open(key)

            return
        }

        if (this.state.is_open) {
            this.issue_close()

            return
        }

        this.issue_open(key)
    }

    public async label_create(name: string): Promise<LabelName | undefined> {
        assert(name.length <= INPUT_LENGTH_MAX)
        assert(this.state.labels.length <= LABEL_COUNT_MAX)

        return this.#label_created(this.#tracker.label_create(name))
    }

    public picker_close(): void {
        assert(this.state.picker !== undefined)
        assert(this.state.is_ready)

        this.#set_state((draft) => {
            draft.picker = undefined
        })
    }

    public picker_highlight(index: number): void {
        assert(Number.isSafeInteger(index))
        assert(index >= 0)

        this.#set_state((draft) => {
            if (draft.picker !== undefined) draft.picker.highlight = index
        })
    }

    public picker_open(request: PickerRequest): void {
        assert(this.state.dialog === undefined)
        assert(
            (request.kind === 'palette') === (request.issue === undefined),
            `the ${request.kind} picker needs an issue, and the palette takes none`,
        )

        this.#set_state((draft) => {
            draft.picker = { ...request, highlight: 0, query: '' }
        })
    }

    public picker_query_set(query: string): void {
        assert(query.length <= INPUT_LENGTH_MAX)
        assert(this.state.picker !== undefined)

        this.#set_state((draft) => {
            if (draft.picker === undefined) return

            draft.picker.highlight = 0
            draft.picker.query = query
        })
    }

    public async project_create(draft: ProjectDraft): Promise<boolean> {
        assert(draft.key.length <= INPUT_LENGTH_MAX)
        assert(this.state.projects.length <= PROJECT_COUNT_MAX)

        return this.#project_created(this.#tracker.project_create(draft))
    }

    public async project_delete(key: ProjectKey): Promise<boolean> {
        assert(key.length > 0)
        assert(this.state.projects.length <= PROJECT_COUNT_MAX)

        return this.#project_deleted(this.#tracker.project_delete(key))
    }

    public project_select(key: ProjectKey | undefined): void {
        assert(this.state.is_ready)
        assert(this.state.projects.length <= PROJECT_COUNT_MAX)
        assert(key === undefined || project_find(this.state.projects, key) !== undefined)

        this.#project_show(key)
        this.#route_push(key)
    }

    public route_restore(): void {
        assert(this.state.is_ready)
        assert(this.state.projects.length <= PROJECT_COUNT_MAX)

        const { project } = this.#router.route()
        const project_known = project_find(this.state.projects, project)?.key

        if (project_known !== project) this.#route_replace(project_known)
        if (project_known === this.state.project) return

        this.#project_show(project_known)
    }

    public start(): void {
        assert(this.#listener === undefined)
        assert(!this.state.is_ready)

        this.#listener = this.#tracker.listen(this)
        void this.#snapshot_settle(this.#tracker.snapshot())
    }

    public stop(): void {
        assert(this.#listener !== undefined)
        assert(this.state.issues.length <= ISSUE_COUNT_MAX)

        this.#tracker.unlisten(this.#listener)
        this.#listener = undefined
        globalThis.clearTimeout(this.#toast_timer)
    }

    public tick(now_ms: number): void {
        assert(Number.isSafeInteger(now_ms))
        assert(now_ms > 0)

        this.#set_state((draft) => {
            draft.now_ms = Math.max(draft.now_ms, now_ms)
        })
    }

    public toast_clear(): void {
        assert(this.state.is_ready)
        assert(this.state.issues.length <= ISSUE_COUNT_MAX)

        globalThis.clearTimeout(this.#toast_timer)
        this.#toast_timer = undefined
        this.#set_state((draft) => {
            draft.toast = undefined
        })
    }

    public toast_show(message: string): void {
        assert(message.length > 0)
        assert(message.length <= TEXT_UNITS_MAX)

        globalThis.clearTimeout(this.#toast_timer)
        this.#toast_timer = globalThis.setTimeout(this.toast_clear.bind(this), TOAST_DURATION_MS)
        this.#set_state((draft) => {
            draft.toast = message
        })
    }

    public tracker_changed(change: TrackerChange): void {
        assert(change.sequence > 0)
        assert(change.kind.length > 0)

        switch (change.kind) {
            case 'comment_added': {
                this.#detail_refresh(change.comment.issue)

                break
            }

            case 'issue_deleted': {
                this.#issue_removed(change.key)

                break
            }

            case 'issue_saved': {
                this.#selection_keep(change.issue)
                this.#issue_put(change.issue)
                this.#detail_refresh(change.issue.key)

                break
            }

            case 'label_deleted': {
                this.#label_removed(change.name)

                break
            }

            case 'label_saved': {
                this.#label_put(change.label)

                break
            }

            case 'project_deleted': {
                this.#project_removed(change.key)

                break
            }

            case 'project_saved': {
                this.#project_put(change.project)

                break
            }

            default: {
                break
            }
        }
    }

    public tracker_reset(): void {
        assert(this.#listener !== undefined)
        assert(this.state.issues.length <= ISSUE_COUNT_MAX)

        void this.#snapshot_settle(this.#tracker.snapshot())

        const selected = this.state.issue_selected

        if (selected !== undefined) {
            if (this.state.is_ready) this.#detail_refresh(selected)
        }
    }
}


function dialog_target(kind: DialogKind, project_count: number): DialogKind {
    assert(project_count >= 0)
    assert(project_count <= PROJECT_COUNT_MAX)

    if (kind !== 'create') return kind
    if (project_count > 0) return kind

    return 'project'
}

function group_reach(
    groups: readonly IssueGroup[],
    shown: Readonly<Record<Status, number>>,
    key: IssueKey,
): GroupReach | undefined {
    assert(groups.length === STATUSES.length)
    assert(Object.keys(shown).length === STATUSES.length)
    assert(key.length > 0)

    const group = groups.find((candidate) => candidate.issues.some((issue) => issue.key === key))

    if (group === undefined) return undefined

    return { shown: group_shown_reaching(group, key, shown[group.status]), status: group.status }
}

function groups_shown_initial(shown: number): Record<Status, number> {
    assert(Number.isSafeInteger(shown))
    assert(shown > 0)

    return {
        backlog: shown,
        canceled: shown,
        done: shown,
        in_progress: shown,
        in_review: shown,
        todo: shown,
    }
}

function is_issue_listed(issue: Issue, view: ListView): boolean {
    assert(issue.key.length > 0)
    assert(view.collapsed.length <= STATUSES.length)

    if (view.collapsed.includes(issue.status)) return false

    return is_issue_visible(issue, view.project, view.filter)
}

function issue_find(issues: readonly Issue[], key: IssueKey | undefined): Issue | undefined {
    assert(issues.length <= ISSUE_COUNT_MAX)
    assert(key === undefined || key.length > 0)

    if (key === undefined) return undefined

    return issues.find((issue) => issue.key === key)
}

function issues_visible(
    groups: readonly IssueGroup[],
    collapsed: readonly Status[],
    shown: Readonly<Record<Status, number>>,
): readonly Issue[] {
    assert(groups.length > 0)
    assert(collapsed.length <= groups.length)
    assert(Object.keys(shown).length === groups.length)

    const open = groups.filter((group) => !collapsed.includes(group.status))

    return open.flatMap((group) => group_rows(group, shown[group.status]))
}

function label_hues(labels: readonly Label[]): ReadonlyMap<LabelName, LabelHue> {
    assert(labels.length <= LABEL_COUNT_MAX)
    assert(labels.every((label) => label.name.length > 0))

    return new Map(labels.map((label) => [label.name, label.hue]))
}

function state_initial(options: StateOptions): WorkspaceState {
    assert(Number.isSafeInteger(options.now_ms))
    assert(options.now_ms > 0)
    assert(options.project === undefined || options.project.length > 0)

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
        labels: [],
        now_ms: options.now_ms,
        picker: undefined,
        project: options.project,
        projects: [],
        toast: undefined,
    }
}
