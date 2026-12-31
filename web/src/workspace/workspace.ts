import { createMemo, createStore, reconcile, snapshot } from 'solid-js'
import type { Accessor, StoreSetter } from 'solid-js'

import { STATUSES } from '../domain/issue'
import {
    GROUP_PAGE_LENGTH,
    group_reach,
    is_issue_listed,
    issue_find,
    issue_groups,
    issue_neighbor,
    issue_step_target,
    issues_visible,
} from '../domain/issue_order'
import {
    issues_labeled,
    label_counts,
    label_find,
    label_hues,
    label_sections,
    labels_used,
} from '../domain/label_order'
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
import { route_of, route_showing } from './router'
import { dialog_target, state_initial } from './workspace_state'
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
import type { IssueGroup, ListView } from '../domain/issue_order'
import type { LabelSections } from '../domain/label_order'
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
import type { Route, Router } from './router'
import type { DialogKind, PickerRequest, StatePatch, WorkspaceState } from './workspace_state'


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
    public readonly label_counts: Accessor<ReadonlyMap<LabelName, number>>
    public readonly label_hues: Accessor<ReadonlyMap<LabelName, LabelHue>>
    public readonly label_sections: Accessor<LabelSections>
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

        const initial = state_initial({ groups_collapsed, now_ms, route: router.route() })
        const [state, set_state] = createStore<WorkspaceState>(initial)

        this.#router = router
        this.#set_state = set_state
        this.#tracker = tracker
        this.state = state
        const labeled = createMemo(() => issues_labeled(state.issues, state.label))
        const groups = createMemo(() => issue_groups(labeled(), state.project, state.filter))

        this.groups = groups

        this.issues_visible = createMemo(() => issues_visible(
            groups(),
            state.groups_collapsed,
            state.groups_shown,
        ))

        this.issue_current = createMemo(() => issue_find(state.issues, state.issue_selected))
        this.label_counts = createMemo(() => label_counts(state.issues, state.project))
        this.label_hues = createMemo(() => label_hues(state.labels))

        const used = createMemo(() => labels_used(state.issues))

        this.label_sections = createMemo(() => label_sections(
            state.labels,
            this.label_counts(),
            used(),
        ))

        this.project_counts = createMemo(() => project_counts(state.issues))

        this.project_sections = createMemo(() => project_sections(
            state.projects,
            this.project_counts(),
        ))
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

            assert(draft.detail.issue.key === key)
            assert(draft.detail.comments.length === result.value.comments.length)
        })
    }

    #group_reveal(key: IssueKey): void {
        assert(key.length > 0)
        assert(this.state.groups_collapsed.length <= STATUSES.length)

        const reach = group_reach(this.groups(), this.state.groups_shown, key)

        if (reach === undefined) return

        assert(reach.shown >= GROUP_PAGE_LENGTH)

        this.#set_state((draft) => {
            const index = draft.groups_collapsed.indexOf(reach.status)

            draft.groups_shown[reach.status] = reach.shown

            if (index !== -1) draft.groups_collapsed.splice(index, 1)

            assert(!draft.groups_collapsed.includes(reach.status))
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

        const { key } = result.value
        const current = route_of(this.state.project, this.state.label)
        const route = route_showing(current, result.value)

        this.#issue_put(result.value)

        this.#state_patch({
            dialog: undefined,
            issue_selected: key,
            label: route.label,
            project: route.project,
        })

        this.#route_push(route)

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

            assert(draft.issues.length > 0)
            assert(draft.issues.length <= ISSUE_COUNT_MAX)
        })
    }

    #issue_removed(key: IssueKey): void {
        assert(key.length > 0)
        assert(this.state.issues.length <= ISSUE_COUNT_MAX)

        this.#set_state((draft) => {
            const index = draft.issues.findIndex((issue) => issue.key === key)

            if (index !== -1) draft.issues.splice(index, 1)

            assert(draft.issues.length < ISSUE_COUNT_MAX || index === -1)
            assert(issue_find(draft.issues, key) === undefined)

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
            this.#state_patch({ dialog: undefined })

            return result.value.name
        }

        this.toast_show(result.problem.message)

        return undefined
    }

    async #label_deleted(pending: Promise<TrackerResult<LabelName>>): Promise<boolean> {
        const result = await pending

        assert(this.state.labels.length <= LABEL_COUNT_MAX)
        assert(result.ok || result.problem.message.length > 0)

        if (!result.ok) {
            this.toast_show(result.problem.message)

            return false
        }

        this.#label_removed(result.value)
        this.#state_patch({ dialog: undefined })

        return true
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

            assert(draft.labels.length > 0)
            assert(draft.labels.length <= LABEL_COUNT_MAX)
        })
    }

    #label_removed(name: LabelName): void {
        assert(name.length > 0)
        assert(this.state.labels.length <= LABEL_COUNT_MAX)

        this.#set_state((draft) => {
            const index = draft.labels.findIndex((label) => label.name === name)

            if (index !== -1) draft.labels.splice(index, 1)

            assert(draft.labels.length < LABEL_COUNT_MAX || index === -1)
            assert(label_find(draft.labels, name) === undefined)
        })

        if (this.state.label !== name) return

        const route = route_of(this.state.project, undefined)

        this.#route_show(route)
        this.#route_replace(route)
    }

    async #project_created(pending: Promise<TrackerResult<Project>>): Promise<boolean> {
        const result = await pending

        assert(this.state.projects.length <= PROJECT_COUNT_MAX)
        assert(result.ok || result.problem.message.length > 0)

        if (!result.ok) {
            this.toast_show(result.problem.message)

            return false
        }

        const route = route_of(result.value.key, undefined)

        this.#project_put(result.value)
        this.#state_patch({ dialog: undefined, label: route.label, project: route.project })
        this.#route_push(route)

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
        this.#state_patch({ dialog: undefined })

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

            assert(draft.projects.length > 0)
            assert(draft.projects.length <= PROJECT_COUNT_MAX)
        })
    }

    #project_removed(key: ProjectKey): void {
        assert(key.length > 0)
        assert(this.state.projects.length <= PROJECT_COUNT_MAX)

        this.#set_state((draft) => {
            const selected = draft.issues.find((issue) => issue.key === draft.issue_selected)

            draft.issues = draft.issues.filter((issue) => issue.project !== key)
            draft.projects = draft.projects.filter((project) => project.key !== key)

            assert(draft.projects.length <= PROJECT_COUNT_MAX)
            assert(project_find(draft.projects, key) === undefined)

            if (selected?.project !== key) return

            draft.issue_selected = undefined
            draft.is_open = false
            draft.detail = undefined
        })

        if (this.state.project !== key) return

        const route = route_of(undefined, undefined)

        this.#route_show(route)
        this.#route_replace(route)
    }

    #route_push(route: Route): void {
        assert(route.project === undefined || route.project.length > 0)
        assert(this.state.projects.length <= PROJECT_COUNT_MAX)

        const problem = this.#router.push(route)

        if (problem !== undefined) this.toast_show(problem)
    }

    #route_replace(route: Route): void {
        assert(route.project === undefined || route.project.length > 0)
        assert(this.state.projects.length <= PROJECT_COUNT_MAX)

        const problem = this.#router.replace(route)

        if (problem !== undefined) this.toast_show(problem)
    }

    #route_show(route: Route): void {
        assert(route.project === undefined || route.project.length > 0)
        assert(this.state.is_ready)

        this.#state_patch({
            detail: undefined,
            filter: '',
            is_open: false,
            label: route.label,
            project: route.project,
        })
    }

    #selection_keep(issue: Issue): void {
        assert(issue.key.length > 0)
        assert(this.state.groups_collapsed.length <= STATUSES.length)

        if (this.state.is_open) return
        if (this.state.issue_selected !== issue.key) return

        const view: ListView = {
            collapsed: this.state.groups_collapsed,
            filter: this.state.filter,
            label: this.state.label,
            project: this.state.project,
        }

        if (is_issue_listed(issue, view)) return

        const neighbor = issue_neighbor(this.issues_visible(), issue.key)

        this.#state_patch({ issue_selected: neighbor })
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

        const label = label_find(loaded.labels, this.state.label)?.name
        const project = project_find(loaded.projects, this.state.project)?.key

        this.#set_state((draft) => {
            reconcile([...loaded.issues], 'key')(draft.issues)
            reconcile([...loaded.labels], 'name')(draft.labels)
            reconcile([...loaded.projects], 'key')(draft.projects)
            draft.is_ready = true
            draft.label = label
            draft.project = project

            assert(draft.issues.length === loaded.issues.length)
            assert(draft.labels.length === loaded.labels.length)
            assert(draft.projects.length === loaded.projects.length)
        })

        this.#route_replace(route_of(project, label))
    }

    #state_patch(change: StatePatch): void {
        assert(Object.keys(change).length > 0)
        assert(this.state.issues.length <= ISSUE_COUNT_MAX)

        this.#set_state((draft) => {
            Object.assign(draft, change)
        })
    }

    public async comment_add(key: IssueKey, body: string): Promise<boolean> {
        assert(body.length <= TEXT_UNITS_MAX)
        assert(this.state.is_ready)

        return this.#comment_settle(this.#tracker.comment_add(key, body))
    }

    public dialog_close(): void {
        assert(this.state.picker === undefined)
        assert(this.state.is_ready)

        this.#state_patch({ dialog: undefined })
    }

    public dialog_open(kind: DialogKind): void {
        assert(this.state.is_ready)
        assert(this.state.picker === undefined)

        const target = dialog_target(kind, this.state.projects.length)

        this.#state_patch({ dialog: target })
    }

    public filter_set(text: string): void {
        assert(text.length <= INPUT_LENGTH_MAX)
        assert(this.state.is_ready)

        this.#state_patch({ filter: text })
    }

    public group_more(status: Status): void {
        assert(this.state.is_ready)
        assert(this.state.groups_shown[status] <= ISSUE_COUNT_MAX)

        this.#set_state((draft) => {
            assert(draft.groups_shown[status] >= GROUP_PAGE_LENGTH)

            draft.groups_shown[status] += GROUP_PAGE_LENGTH

            assert(draft.groups_shown[status] > GROUP_PAGE_LENGTH)
        })
    }

    public group_toggle(status: Status): readonly Status[] {
        assert(this.state.is_ready)
        assert(this.state.groups_collapsed.length <= this.groups().length)

        const collapsed = groups_collapsed_toggle(this.state.groups_collapsed, status)

        this.#state_patch({ groups_collapsed: [...collapsed] })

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

        this.#state_patch({ detail: undefined, is_open: false })
    }

    public async issue_create(draft: IssueDraft): Promise<boolean> {
        assert(this.state.is_ready)
        assert(this.state.issues.length < ISSUE_COUNT_MAX)

        return this.#issue_created(this.#tracker.issue_create(draft))
    }

    public issue_open(key: IssueKey): void {
        assert(this.state.is_ready)
        assert(issue_find(this.state.issues, key) !== undefined)

        this.#state_patch({ detail: undefined, is_open: true, issue_selected: key })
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

        this.#state_patch({ issue_selected: key })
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

    public async label_delete(name: LabelName): Promise<boolean> {
        assert(name.length > 0)
        assert(this.state.labels.length <= LABEL_COUNT_MAX)

        return this.#label_deleted(this.#tracker.label_delete(name))
    }

    public label_select(name: LabelName | undefined): void {
        assert(this.state.is_ready)
        assert(this.state.labels.length <= LABEL_COUNT_MAX)
        assert(name === undefined || label_find(this.state.labels, name) !== undefined)

        const route = route_of(this.state.project, name)

        this.#route_show(route)
        this.#route_push(route)
    }

    public picker_close(): void {
        assert(this.state.picker !== undefined)
        assert(this.state.is_ready)

        this.#state_patch({ picker: undefined })
    }

    public picker_dialog_open(kind: DialogKind): void {
        assert(this.state.dialog === undefined)
        assert(this.state.picker !== undefined)

        const target = dialog_target(kind, this.state.projects.length)

        this.#state_patch({ dialog: target, picker: undefined })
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

        this.#state_patch({ picker: { ...request, highlight: 0, query: '' } })
    }

    public picker_query_set(query: string): void {
        assert(query.length <= INPUT_LENGTH_MAX)
        assert(this.state.picker !== undefined)

        this.#set_state((draft) => {
            if (draft.picker === undefined) return

            assert(draft.picker.highlight >= 0)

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

        const route = route_of(key, undefined)

        this.#route_show(route)
        this.#route_push(route)
    }

    public route_restore(): void {
        assert(this.state.is_ready)
        assert(this.state.projects.length <= PROJECT_COUNT_MAX)

        const route = this.#router.route()
        const label = label_find(this.state.labels, route.label)?.name
        const project = project_find(this.state.projects, route.project)?.key
        const known = route_of(project, label)
        const is_shown = this.state.label === label && this.state.project === project

        this.#route_replace(known)

        if (!is_shown) this.#route_show(known)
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

            assert(draft.now_ms >= now_ms)
        })
    }

    public toast_clear(): void {
        assert(this.state.is_ready)
        assert(this.state.issues.length <= ISSUE_COUNT_MAX)

        globalThis.clearTimeout(this.#toast_timer)
        this.#toast_timer = undefined
        this.#state_patch({ toast: undefined })
    }

    public toast_show(message: string): void {
        assert(message.length > 0)
        assert(message.length <= TEXT_UNITS_MAX)

        globalThis.clearTimeout(this.#toast_timer)
        this.#toast_timer = globalThis.setTimeout(this.toast_clear.bind(this), TOAST_DURATION_MS)
        this.#state_patch({ toast: message })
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
