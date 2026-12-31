import { createMemo, createSignal, For, Show, useContext } from 'solid-js'
import type { Accessor, Setter } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { COMMENT_LENGTH_MAX } from '../domain/limits'
import { TEXT_UNITS_MAX } from '../domain/text_rules'
import { time_long, time_relative } from '../domain/time_text'
import { assert } from '../lib/assert'
import { activity_entries, activity_text } from '../workspace/activity'
import { Workspace } from '../workspace/workspace'
import { WorkspaceContext } from '../workspace/workspace_context'
import { MarkdownView } from './markdown_view'
import type { Issue } from '../domain/issue'
import type { ActivityEntry } from '../workspace/activity'


interface ActivityEntryProperties {
    readonly entry: ActivityEntry
}

interface IssueActivityProperties {
    readonly issue: Issue
}

interface ComposerBinding {
    readonly body: Accessor<string>
    readonly properties: IssueActivityProperties
    readonly set_body: Setter<string>
    readonly workspace: Workspace
}


export function IssueActivity(properties: IssueActivityProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    return (
        <section aria-label="Activity" class="activity">
            <h2 class="activity-title">Activity</h2>
            <Show when={is_detail_loaded(workspace, properties.issue)}>
                <ActivityFeed issue={properties.issue} />
            </Show>
        </section>
    )
}

function activity_entry_render(entry: Accessor<ActivityEntry>): JSX.Element {
    return <ActivityItem entry={entry()} />
}

function activity_key(entry: ActivityEntry): string {
    assert(entry.id.length > 0)
    assert(entry.kind.length > 0)

    return entry.id
}

function ActivityFeed(properties: IssueActivityProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)
    const [body, set_body] = createSignal('')
    const entries = createMemo(() => activity_entries(workspace.state.detail))

    assert(workspace instanceof Workspace)

    const binding: ComposerBinding = { body, properties, set_body, workspace }

    return (
        <>
            <ol class="activity-list">
                <For each={entries()} keyed={activity_key}>{activity_entry_render}</For>
            </ol>
            <div class="composer">
                <textarea
                    aria-label="Comment"
                    class="composer-input"
                    maxlength={COMMENT_LENGTH_MAX}
                    onInput={[composer_input, binding]}
                    onKeyDown={[composer_key, binding]}
                    placeholder="Leave a comment"
                    value={body()}
                />
                <button
                    class="button"
                    disabled={body().trim().length === 0}
                    onClick={[composer_click, binding]}
                    type="button"
                >
                    Comment
                </button>
            </div>
        </>
    )
}

function ActivityItem(properties: ActivityEntryProperties): JSX.Element {
    const workspace = useContext(WorkspaceContext)

    assert(workspace instanceof Workspace)

    return (
        <li class={['activity-item', `activity-${properties.entry.kind}`]}>
            <span class="activity-actor">{entry_actor(properties.entry)}</span>
            <Show
                fallback={<span class="activity-text">{entry_text(properties.entry)}</span>}
                when={entry_body(properties.entry)}
            >
                {body_render}
            </Show>
            <time class="activity-time" title={time_long(entry_time(properties.entry))}>
                {time_relative({
                    moment_ms: entry_time(properties.entry),
                    now_ms: workspace.state.now_ms,
                })}
            </time>
        </li>
    )
}

function body_render(body: Accessor<string>): JSX.Element {
    return (
        <div class="activity-text">
            <MarkdownView text={body()} />
        </div>
    )
}

function composer_click(binding: ComposerBinding, event: MouseEvent): void {
    assert(event.type === 'click')
    assert(binding.workspace.state.is_ready)

    composer_send(binding)
}

function composer_input(binding: ComposerBinding, event: InputEvent): void {
    assert(event.currentTarget instanceof HTMLTextAreaElement)
    assert(binding.workspace.state.is_ready)

    binding.set_body(event.currentTarget.value)
}

function composer_key(binding: ComposerBinding, event: KeyboardEvent): void {
    assert(event.type === 'keydown')
    assert(binding.workspace.state.is_ready)

    if (event.key !== 'Enter') return

    const is_modified = event.ctrlKey || event.metaKey

    if (!is_modified) return

    event.preventDefault()
    composer_send(binding)
}

function composer_send(binding: ComposerBinding): void {
    assert(binding.workspace.state.is_ready)
    assert(binding.body().length <= TEXT_UNITS_MAX)

    const body = binding.body().trim()

    if (body.length === 0) return

    const pending = binding.workspace.comment_add(binding.properties.issue.key, body)

    void composer_sent(binding, pending)
}

async function composer_sent(binding: ComposerBinding, pending: Promise<boolean>): Promise<void> {
    const is_sent = await pending

    assert(binding.workspace.state.is_ready)

    if (is_sent) binding.set_body('')
}

function entry_actor(entry: ActivityEntry): string {
    assert(entry.id.length > 0)

    if (entry.kind === 'comment') return entry.comment.actor

    return entry.event.actor
}

function entry_body(entry: ActivityEntry): string | undefined {
    assert(entry.id.length > 0)

    if (entry.kind === 'comment') return entry.comment.body

    return undefined
}

function entry_text(entry: ActivityEntry): string {
    assert(entry.id.length > 0)

    if (entry.kind === 'comment') return entry.comment.body

    return activity_text(entry.event)
}

function entry_time(entry: ActivityEntry): number {
    assert(entry.id.length > 0)

    if (entry.kind === 'comment') return entry.comment.created_ms

    return entry.event.at_ms
}

function is_detail_loaded(workspace: Workspace, issue: Issue): boolean {
    assert(issue.key.length > 0)

    return workspace.state.detail?.issue.key === issue.key
}
