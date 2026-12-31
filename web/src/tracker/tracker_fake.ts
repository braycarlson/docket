import { is_status_closed, LABEL_HUES } from '../domain/issue'
import { is_project_key, issue_key_format } from '../domain/issue_key'
import {
    COMMENT_COUNT_MAX,
    COMMENT_COUNT_PER_ISSUE_MAX,
    COMMENT_TEXT_BYTES_MAX,
    EVENT_COUNT_MAX,
    EVENT_DROP_DIVISOR,
    ISSUE_COUNT_MAX,
    ISSUE_NUMBER_MAX,
    LABEL_COUNT_MAX,
    PROJECT_COUNT_MAX,
} from '../domain/limits'
import {
    comment_check,
    is_label_name,
    label_check,
    project_name_check,
    TEXT_UNITS_MAX,
} from '../domain/text_rules'
import { assert } from '../lib/assert'
import { change_apply, change_kind, change_values, is_change_equal } from './issue_change'
import { Listeners } from './listeners'
import {
    change_inputs,
    change_problem,
    draft_inputs,
    draft_problem,
    encoding_problem,
    problem,
    result_failure,
    result_success,
} from './tracker_rules'
import type {
    Actor,
    Comment,
    Issue,
    IssueEvent,
    IssueEventKind,
    IssueKey,
    Label,
    LabelName,
    Project,
    ProjectKey,
    Status,
} from '../domain/issue'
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
    TrackerProblem,
    TrackerResult,
} from './tracker'
import type { TrackerState } from './tracker_rules'


export interface Clock {
    readonly now_ms: () => number
}

interface EventRecord {
    readonly actor: Actor
    readonly at_ms: number
    readonly issue: IssueKey
    readonly kind: IssueEventKind
    readonly value_new: string
    readonly value_old: string
}

type SequenceOmitted<Change> = Change extends TrackerChange ? Omit<Change, 'sequence'> : never

type ChangeBody = SequenceOmitted<TrackerChange>


const CHANGE_COUNT_PER_ISSUE_MAX = 2
const CHANGE_PENDING_COUNT_MAX = (ISSUE_COUNT_MAX * CHANGE_COUNT_PER_ISSUE_MAX) + 1
const COMMENT_STORAGE_MESSAGE = 'The tracker\'s comment storage is full.'
const EVENT_DROP_COUNT = Math.floor(EVENT_COUNT_MAX / EVENT_DROP_DIVISOR)
const UTF8 = Object.freeze(new TextEncoder())

const PROJECT_KEY_MESSAGE = 'Project key is 2 to 6 capital letters or digits, '
    + 'starting with a letter.'


export class TrackerFake implements Tracker {
    readonly #actor: Actor
    #changes: TrackerChange[] = []
    readonly #clock: Clock
    readonly #comment_counts = new Map<IssueKey, number>()
    #comment_text_bytes = 0
    #comments: Comment[] = []
    #comments_sequence = 0
    #events: IssueEvent[] = []
    #events_sequence = 0
    #is_notifying = false
    readonly #issues = new Map<IssueKey, Issue>()
    #labels: Label[] = []
    readonly #listeners = new Listeners()
    readonly #numbers = new Map<ProjectKey, number>()
    readonly #projects: Project[] = []
    #sequence = 0

    public constructor(clock: Clock, actor: Actor) {
        assert(Number.isSafeInteger(clock.now_ms()))
        assert(actor.length > 0)

        this.#actor = actor
        this.#clock = clock
    }

    #change_current(change: TrackerChange): TrackerChange | undefined {
        assert(change.sequence > 0)
        assert(this.#is_notifying)

        if (change.kind !== 'issue_saved') return change

        const issue = this.#issues.get(change.issue.key)

        if (issue === undefined) return undefined

        return { ...change, issue: structuredClone(issue) }
    }

    #change_queue(body: ChangeBody): void {
        assert(body.kind.length > 0)
        assert(this.#changes.length < CHANGE_PENDING_COUNT_MAX)

        this.#sequence += 1
        this.#changes.push({ ...body, sequence: this.#sequence })
    }

    #changes_flush(): void {
        assert(!this.#is_notifying, 'a listener wrote to the tracker while it was being notified')
        assert(this.#changes.length <= CHANGE_PENDING_COUNT_MAX)

        const changes = this.#changes

        this.#changes = []
        this.#is_notifying = true

        for (let index = 0; index < changes.length; index += 1) {
            const change = changes[index]

            assert(change !== undefined)

            const current = this.#change_current(change)

            if (current !== undefined) this.#listeners.changed(current)
        }

        this.#is_notifying = false
    }

    #comment_problem(key: IssueKey, body: string): TrackerProblem | undefined {
        assert(this.#issues.has(key))
        assert(body.isWellFormed())
        assert(this.#comment_text_bytes <= COMMENT_TEXT_BYTES_MAX)

        const count = this.#comment_counts.get(key) ?? 0

        if (count >= COMMENT_COUNT_PER_ISSUE_MAX) {
            const limit = String(COMMENT_COUNT_PER_ISSUE_MAX)

            return problem('comment', `${key} holds ${limit} comments, its limit.`)
        }

        if (this.#comments.length >= COMMENT_COUNT_MAX) {
            const limit = String(COMMENT_COUNT_MAX)

            return problem('comment', `The tracker holds ${limit} comments, its limit.`)
        }

        const room = COMMENT_TEXT_BYTES_MAX - this.#comment_text_bytes

        if (utf8_length(body) > room) return problem('comment', COMMENT_STORAGE_MESSAGE)

        return undefined
    }

    #comments_forget(key: IssueKey): void {
        assert(!this.#issues.has(key))
        assert(this.#comments.length <= COMMENT_COUNT_MAX)

        const kept = this.#comments.filter((comment) => comment.issue !== key)
        const forgotten = this.#comments.filter((comment) => comment.issue === key)
        const bytes = forgotten.reduce((total, comment) => total + utf8_length(comment.body), 0)
        const is_counted = this.#comment_counts.delete(key)

        this.#comments = kept
        this.#comment_text_bytes -= bytes

        assert(is_counted === forgotten.length > 0)
        assert(this.#comment_text_bytes >= 0)
    }

    #event_record(record: EventRecord): void {
        assert(this.#events.length <= EVENT_COUNT_MAX)
        assert(this.#issues.has(record.issue))

        if (this.#events.length === EVENT_COUNT_MAX) {
            this.#events = this.#events.slice(EVENT_DROP_COUNT)
        }

        this.#events_sequence += 1
        this.#events.push({ ...record, sequence: this.#events_sequence })
    }

    #issue_change_write(
        key: IssueKey,
        change: IssueChange,
        actor: Actor,
        at_ms: number,
    ): TrackerResult<Issue> {
        assert(actor.length > 0)
        assert(Number.isSafeInteger(at_ms))

        const issue = this.#issues.get(key)

        if (issue === undefined) return result_failure(problem('issue', `${key} does not exist.`))
        if (is_change_equal(issue, change)) return result_success(structuredClone(issue))

        const change_issue_problem = change_problem(this.#state(), issue, change)

        if (change_issue_problem !== undefined) return result_failure(change_issue_problem)

        const issue_new = change_apply(issue, change, Math.max(at_ms, issue.updated_ms))
        const kind = change_kind(change)

        this.#issue_save(issue_new)
        this.#event_record({ actor, at_ms, issue: key, kind, ...change_values(issue, change) })

        return result_success(structuredClone(issue_new))
    }

    #issue_forget(key: IssueKey, actor: Actor, at_ms: number): void {
        assert(actor.length > 0)
        assert(Number.isSafeInteger(at_ms))

        const is_deleted = this.#issues.delete(key)

        assert(is_deleted)

        this.#references_clear(key, actor, at_ms)
        this.#comments_forget(key)
        this.#events = this.#events.filter((event) => event.issue !== key)
        this.#change_queue({ key, kind: 'issue_deleted' })
    }

    #issue_save(issue: Issue): void {
        assert(issue.updated_ms >= issue.created_ms)
        assert(is_status_closed(issue.status) === (issue.closed_ms !== undefined))

        this.#issues.set(issue.key, issue)
        this.#change_queue({ issue: structuredClone(issue), kind: 'issue_saved' })
    }

    #now(): number {
        const now_ms = this.#clock.now_ms()

        assert(Number.isSafeInteger(now_ms))
        assert(now_ms >= 0)

        return now_ms
    }

    #references_clear(key: IssueKey, actor: Actor, at_ms: number): void {
        assert(!this.#issues.has(key))
        assert(Number.isSafeInteger(at_ms))

        const issues = this.#issues.values().toArray()

        for (let index = 0; index < issues.length; index += 1) {
            const issue = issues[index]

            assert(issue !== undefined)

            if (issue.parent === key) {
                const change = { field: 'parent', value: undefined } as const
                const result = this.#issue_change_write(issue.key, change, actor, at_ms)

                assert(result.ok, `clearing the parent of ${issue.key} failed`)
            }

            if (issue.blocked_by.includes(key)) {
                const value = issue.blocked_by.filter((blocker) => blocker !== key)
                const change = { field: 'blocked_by', value } as const
                const result = this.#issue_change_write(issue.key, change, actor, at_ms)

                assert(result.ok, `clearing the blockers of ${issue.key} failed`)
            }
        }
    }

    #state(): TrackerState {
        assert(this.#issues.size <= ISSUE_COUNT_MAX)
        assert(this.#labels.length <= LABEL_COUNT_MAX)

        return { issues: this.#issues, labels: this.#labels, projects: this.#projects }
    }

    public async comment_add(key: IssueKey, body: string): Promise<TrackerResult<Comment>> {
        assert(body.length <= TEXT_UNITS_MAX)
        assert(this.#comments.length <= COMMENT_COUNT_MAX)

        const actor = this.#actor

        return Promise.try(() => this.comment_add_at(key, body, actor, this.#now()))
    }

    public comment_add_at(
        key: IssueKey,
        body: string,
        actor: Actor,
        at_ms: number,
    ): TrackerResult<Comment> {
        assert(body.length <= TEXT_UNITS_MAX)
        assert(Number.isSafeInteger(at_ms))

        const broken = encoding_problem([{ field: 'comment', text: body }])

        if (broken !== undefined) return result_failure(broken)

        const issue = this.#issues.get(key)

        if (issue === undefined) return result_failure(problem('issue', `${key} does not exist.`))

        const body_problem = comment_check(body) ?? this.#comment_problem(key, body)

        if (body_problem !== undefined) return result_failure(body_problem)

        this.#comments_sequence += 1

        const comment: Comment = {
            actor,
            body,
            created_ms: at_ms,
            issue: key,
            sequence: this.#comments_sequence,
        }

        this.#comments.push(comment)
        this.#comment_counts.set(key, (this.#comment_counts.get(key) ?? 0) + 1)
        this.#comment_text_bytes += utf8_length(body)
        this.#issue_save({ ...issue, updated_ms: Math.max(issue.updated_ms, at_ms) })
        this.#event_record(event_blank(actor, at_ms, key, 'comment'))
        this.#change_queue({ comment: structuredClone(comment), kind: 'comment_added' })
        this.#changes_flush()

        return result_success(structuredClone(comment))
    }

    public async issue_change(key: IssueKey, change: IssueChange): Promise<TrackerResult<Issue>> {
        assert(this.#issues.size <= ISSUE_COUNT_MAX)
        assert(this.#actor.length > 0)

        const actor = this.#actor

        return Promise.try(() => this.issue_change_at(key, change, actor, this.#now()))
    }

    public issue_change_at(
        key: IssueKey,
        change: IssueChange,
        actor: Actor,
        at_ms: number,
    ): TrackerResult<Issue> {
        assert(actor.length > 0)
        assert(Number.isSafeInteger(at_ms))

        const broken = encoding_problem(change_inputs(change))

        if (broken !== undefined) return result_failure(broken)

        const result = this.#issue_change_write(key, change, actor, at_ms)

        this.#changes_flush()

        return result
    }

    public async issue_create(draft: IssueDraft): Promise<TrackerResult<Issue>> {
        assert(this.#issues.size <= ISSUE_COUNT_MAX)
        assert(this.#actor.length > 0)

        return Promise.try(() => this.issue_create_at(draft, this.#actor, this.#now()))
    }

    public issue_create_at(draft: IssueDraft, actor: Actor, at_ms: number): TrackerResult<Issue> {
        assert(actor.length > 0)
        assert(Number.isSafeInteger(at_ms))

        const draft_issue_problem = encoding_problem(draft_inputs(draft))
            ?? draft_problem(this.#state(), draft)

        if (draft_issue_problem !== undefined) return result_failure(draft_issue_problem)

        const number = this.#numbers.get(draft.project) ?? 1

        if (number > ISSUE_NUMBER_MAX) {
            const message = `Project ${draft.project} has used its last issue number.`

            return result_failure(problem('project', message))
        }

        const issue: Issue = {
            blocked_by: [...draft.blocked_by],
            closed_ms: closed_ms_initial(draft.status, at_ms),
            created_ms: at_ms,
            description: draft.description,
            estimate_minutes: draft.estimate_minutes,
            key: issue_key_format(draft.project, number),
            labels: [...draft.labels],
            number,
            parent: draft.parent,
            priority: draft.priority,
            project: draft.project,
            status: draft.status,
            title: draft.title,
            updated_ms: at_ms,
        }

        this.#numbers.set(draft.project, number + 1)
        this.#issue_save(issue)
        this.#event_record(event_blank(actor, at_ms, issue.key, 'created'))
        this.#changes_flush()

        return result_success(structuredClone(issue))
    }

    public async issue_delete(key: IssueKey): Promise<TrackerResult<IssueKey>> {
        assert(this.#issues.size <= ISSUE_COUNT_MAX)
        assert(this.#actor.length > 0)

        return Promise.try(() => this.issue_delete_at(key, this.#actor, this.#now()))
    }

    public issue_delete_at(key: IssueKey, actor: Actor, at_ms: number): TrackerResult<IssueKey> {
        assert(actor.length > 0)
        assert(Number.isSafeInteger(at_ms))

        if (!this.#issues.has(key)) {
            return result_failure(problem('issue', `${key} does not exist.`))
        }

        this.#issue_forget(key, actor, at_ms)
        this.#changes_flush()

        return result_success(key)
    }

    public async issue_detail(key: IssueKey): Promise<TrackerResult<IssueDetail>> {
        assert(this.#issues.size <= ISSUE_COUNT_MAX)
        assert(this.#events.length <= EVENT_COUNT_MAX)

        return Promise.try(() => this.issue_detail_at(key))
    }

    public issue_detail_at(key: IssueKey): TrackerResult<IssueDetail> {
        assert(this.#issues.size <= ISSUE_COUNT_MAX)
        assert(this.#comments.length <= COMMENT_COUNT_MAX)

        const issue = this.#issues.get(key)

        if (issue === undefined) return result_failure(problem('issue', `${key} does not exist.`))

        const detail: IssueDetail = {
            comments: this.#comments.filter((comment) => comment.issue === key),
            events: this.#events.filter((event) => event.issue === key),
            issue,
        }

        return result_success(structuredClone(detail))
    }

    public issue_numbers_skip(project: ProjectKey, count: number): void {
        assert(Number.isSafeInteger(count))
        assert(count > 0)

        const number = this.#numbers.get(project)

        assert(number !== undefined, `Project ${project} does not exist`)
        assert(number + count <= ISSUE_NUMBER_MAX + 1)

        this.#numbers.set(project, number + count)
    }

    public async label_create(name: string): Promise<TrackerResult<Label>> {
        assert(name.length <= TEXT_UNITS_MAX)
        assert(this.#labels.length <= LABEL_COUNT_MAX)

        return Promise.try(() => this.label_create_at(name))
    }

    public label_create_at(name: string): TrackerResult<Label> {
        assert(name.length <= TEXT_UNITS_MAX)
        assert(this.#labels.length <= LABEL_COUNT_MAX)

        const name_problem = encoding_problem([{ field: 'label', text: name }]) ?? label_check(name)

        if (name_problem !== undefined) return result_failure(name_problem)

        assert(is_label_name(name))

        if (this.#labels.some((label) => label.name === name)) {
            return result_failure(problem('label', `Label ${name} exists.`))
        }

        if (this.#labels.length >= LABEL_COUNT_MAX) {
            const limit = String(LABEL_COUNT_MAX)

            return result_failure(problem('label', `The tracker holds ${limit} labels, its limit.`))
        }

        const hue = LABEL_HUES[this.#labels.length % LABEL_HUES.length]

        assert(hue !== undefined)

        const label: Label = { hue, name }

        this.#labels.push(label)
        this.#change_queue({ kind: 'label_saved', label: structuredClone(label) })
        this.#changes_flush()

        return result_success(structuredClone(label))
    }

    public async label_delete(name: LabelName): Promise<TrackerResult<LabelName>> {
        assert(this.#labels.length <= LABEL_COUNT_MAX)
        assert(this.#actor.length > 0)

        return Promise.try(() => this.label_delete_at(name, this.#actor, this.#now()))
    }

    public label_delete_at(name: LabelName, actor: Actor, at_ms: number): TrackerResult<LabelName> {
        assert(actor.length > 0)
        assert(Number.isSafeInteger(at_ms))

        if (this.#labels.every((label) => label.name !== name)) {
            return result_failure(problem('label', `Label ${name} does not exist.`))
        }

        const issues = this.#issues.values().toArray()

        for (let index = 0; index < issues.length; index += 1) {
            const issue = issues[index]

            assert(issue !== undefined)

            if (issue.labels.includes(name)) {
                const value = issue.labels.filter((label) => label !== name)
                const change = { field: 'labels', value } as const
                const result = this.#issue_change_write(issue.key, change, actor, at_ms)

                assert(result.ok, `removing label ${name} from ${issue.key} failed`)
            }
        }

        this.#labels = this.#labels.filter((label) => label.name !== name)
        this.#change_queue({ kind: 'label_deleted', name })
        this.#changes_flush()

        return result_success(name)
    }

    public listen(listener: TrackerListener): ListenerID {
        assert(this.#issues.size <= ISSUE_COUNT_MAX)
        assert(!this.#is_notifying)

        return this.#listeners.add(listener)
    }

    public async project_create(draft: ProjectDraft): Promise<TrackerResult<Project>> {
        assert(this.#projects.length <= PROJECT_COUNT_MAX)
        assert(this.#actor.length > 0)

        return Promise.try(() => this.project_create_at(draft, this.#now()))
    }

    public project_create_at(draft: ProjectDraft, at_ms: number): TrackerResult<Project> {
        assert(this.#projects.length <= PROJECT_COUNT_MAX)
        assert(Number.isSafeInteger(at_ms))

        const { key, name } = draft

        const broken = encoding_problem([
            { field: 'project_key', text: key },
            { field: 'project_name', text: name },
        ])

        if (broken !== undefined) return result_failure(broken)
        if (!is_project_key(key)) return result_failure(problem('project_key', PROJECT_KEY_MESSAGE))

        const name_problem = project_name_check(name)

        if (name_problem !== undefined) return result_failure(name_problem)

        if (this.#projects.some((project) => project.key === key)) {
            return result_failure(problem('project_key', `Project ${key} exists.`))
        }

        if (this.#projects.length >= PROJECT_COUNT_MAX) {
            const limit = String(PROJECT_COUNT_MAX)

            const message = `The tracker holds ${limit} projects, its limit.`

            return result_failure(problem('project', message))
        }

        const project: Project = { created_ms: at_ms, key, name }

        this.#projects.push(project)
        this.#numbers.set(key, 1)
        this.#change_queue({ kind: 'project_saved', project: structuredClone(project) })
        this.#changes_flush()

        return result_success(structuredClone(project))
    }

    public async project_delete(key: ProjectKey): Promise<TrackerResult<ProjectKey>> {
        assert(this.#projects.length <= PROJECT_COUNT_MAX)
        assert(this.#actor.length > 0)

        return Promise.try(() => this.project_delete_at(key, this.#actor, this.#now()))
    }

    public project_delete_at(
        key: ProjectKey,
        actor: Actor,
        at_ms: number,
    ): TrackerResult<ProjectKey> {
        assert(actor.length > 0)
        assert(Number.isSafeInteger(at_ms))

        if (this.#projects.every((project) => project.key !== key)) {
            return result_failure(problem('project', `Project ${key} does not exist.`))
        }

        const doomed = this.#issues
            .values()
            .filter((issue) => issue.project === key)
            .map((issue) => issue.key)
            .toArray()

        for (let index = 0; index < doomed.length; index += 1) {
            const issue = doomed[index]

            assert(issue !== undefined)

            this.#issue_forget(issue, actor, at_ms)
        }

        const position = this.#projects.findIndex((project) => project.key === key)
        const is_numbered = this.#numbers.delete(key)

        this.#projects.splice(position, 1)
        this.#change_queue({ key, kind: 'project_deleted' })
        this.#changes_flush()

        assert(is_numbered)
        assert(this.#issues.values().every((issue) => issue.project !== key))

        return result_success(key)
    }

    public async project_rename(key: ProjectKey, name: string): Promise<TrackerResult<Project>> {
        assert(name.length <= TEXT_UNITS_MAX)
        assert(this.#projects.length <= PROJECT_COUNT_MAX)

        return Promise.try(() => this.project_rename_at(key, name))
    }

    public project_rename_at(key: ProjectKey, name: string): TrackerResult<Project> {
        assert(name.length <= TEXT_UNITS_MAX)
        assert(this.#projects.length <= PROJECT_COUNT_MAX)

        const broken = encoding_problem([{ field: 'project_name', text: name }])

        if (broken !== undefined) return result_failure(broken)

        const index = this.#projects.findIndex((project) => project.key === key)
        const project = this.#projects[index]

        if (project === undefined) {
            return result_failure(problem('project', `Project ${key} does not exist.`))
        }

        const name_problem = project_name_check(name)

        if (name_problem !== undefined) return result_failure(name_problem)

        const project_new: Project = { ...project, name }

        this.#projects[index] = project_new
        this.#change_queue({ kind: 'project_saved', project: structuredClone(project_new) })
        this.#changes_flush()

        return result_success(structuredClone(project_new))
    }

    public async snapshot(): Promise<TrackerResult<Snapshot>> {
        assert(this.#issues.size <= ISSUE_COUNT_MAX)
        assert(this.#projects.length <= PROJECT_COUNT_MAX)

        return Promise.try(() => result_success(this.snapshot_now()))
    }

    public snapshot_now(): Snapshot {
        assert(this.#issues.size <= ISSUE_COUNT_MAX)
        assert(this.#labels.length <= LABEL_COUNT_MAX)

        const snapshot: Snapshot = {
            issues: this.#issues.values().toArray(),
            labels: this.#labels,
            projects: this.#projects,
            sequence: this.#sequence,
        }

        return structuredClone(snapshot)
    }

    public unlisten(id: ListenerID): void {
        assert(this.#issues.size <= ISSUE_COUNT_MAX)
        assert(!this.#is_notifying)

        this.#listeners.remove(id)
    }
}


function closed_ms_initial(status: Status, at_ms: number): number | undefined {
    assert(Number.isSafeInteger(at_ms))
    assert(at_ms >= 0)

    if (is_status_closed(status)) return at_ms

    return undefined
}

function event_blank(
    actor: Actor,
    at_ms: number,
    issue: IssueKey,
    kind: IssueEventKind,
): EventRecord {
    assert(actor.length > 0)
    assert(Number.isSafeInteger(at_ms))

    return { actor, at_ms, issue, kind, value_new: '', value_old: '' }
}

function utf8_length(text: string): number {
    assert(text.length <= TEXT_UNITS_MAX)
    assert(text.isWellFormed())

    return UTF8.encode(text).length
}
