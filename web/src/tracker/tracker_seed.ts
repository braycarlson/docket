import { actor_from } from '../domain/issue'
import { project_key_from } from '../domain/issue_key'
import { ISSUE_COUNT_MAX, LABEL_COUNT_MAX, PROJECT_COUNT_MAX } from '../domain/limits'
import { label_name_from } from '../domain/text_rules'
import { assert } from '../lib/assert'
import type { IssueKey, Priority, Status } from '../domain/issue'
import type { IssueDraft } from './tracker'
import type { TrackerFake } from './tracker_fake'


interface SeedComment {
    readonly actor: string
    readonly age_hours: number
    readonly body: string
}

interface SeedMove {
    readonly actor: string
    readonly age_hours: number
    readonly status: Status
}

interface SeedIssue {
    readonly actor: string
    readonly age_hours: number
    readonly blocked_by: readonly string[]
    readonly comments: readonly SeedComment[]
    readonly description: string
    readonly estimate_minutes: number | undefined
    readonly handle: string
    readonly labels: readonly string[]
    readonly moves: readonly SeedMove[]
    readonly parent: string | undefined
    readonly priority: Priority
    readonly project: string
    readonly status: Status
    readonly title: string
}

interface SeedOperation {
    readonly at_ms: number
    readonly comment: SeedComment | undefined
    readonly key: IssueKey
    readonly move: SeedMove | undefined
}

interface SeedProject {
    readonly age_hours: number
    readonly key: string
    readonly name: string
}


const ACTOR_SELF = 'you'
const AGENT_CLAUDE = 'claude-code'
const AGENT_CODEX = 'codex'
const AGENT_CURSOR = 'cursor'
const HOUR_MS = 3_600_000

const SEED_LABELS: readonly string[] = Object.freeze([
    'agent',
    'bug',
    'docs',
    'feature',
    'infra',
    'performance',
    'security',
    'ux',
])

const SEED_PROJECTS: readonly SeedProject[] = Object.freeze([
    { age_hours: 400, key: 'DOCKET', name: 'Docket' },
    { age_hours: 380, key: 'WEB', name: 'Web App' },
    { age_hours: 360, key: 'API', name: 'Billing API' },
])

const SEED_ISSUES: readonly SeedIssue[] = Object.freeze([
    {
        actor: ACTOR_SELF,
        age_hours: 200,
        blocked_by: [],
        comments: [],
        description: 'Compile the SQLite amalgamation into the binary. Issues, comments, and '
            + 'events get STRICT tables, and FTS5 indexes titles, descriptions, and comments.',
        estimate_minutes: 360,
        handle: 'docket_sqlite',
        labels: ['infra'],
        moves: [],
        parent: undefined,
        priority: 'high',
        project: 'DOCKET',
        status: 'todo',
        title: 'Store issues in SQLite with WAL and FTS5',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 190,
        blocked_by: ['docket_sqlite'],
        comments: [
            {
                actor: ACTOR_SELF,
                age_hours: 150,
                body: 'Start with tools only. Resources and prompts can wait.',
            },
        ],
        description: 'Answer server/discover, tools/list, and tools/call for the 2026-07-28 '
            + 'revision. Done when Claude Code creates and lists issues through it.',
        estimate_minutes: 480,
        handle: 'docket_mcp',
        labels: ['agent', 'feature'],
        moves: [],
        parent: undefined,
        priority: 'urgent',
        project: 'DOCKET',
        status: 'todo',
        title: 'Answer MCP tool calls over Streamable HTTP',
    },
    {
        actor: AGENT_CLAUDE,
        age_hours: 140,
        blocked_by: [],
        comments: [],
        description: 'Return supported versions, capabilities, and the instructions string. '
            + 'Clients cache the answer for ttlMs.',
        estimate_minutes: 120,
        handle: 'docket_discover',
        labels: ['agent'],
        moves: [],
        parent: 'docket_mcp',
        priority: 'high',
        project: 'DOCKET',
        status: 'todo',
        title: 'Implement server/discover',
    },
    {
        actor: AGENT_CLAUDE,
        age_hours: 139,
        blocked_by: [],
        comments: [],
        description: 'Clients built on the 2025 revisions still send initialize. Answer it with '
            + 'the same capabilities and instructions, and mint no session.',
        estimate_minutes: 90,
        handle: 'docket_initialize',
        labels: ['agent'],
        moves: [],
        parent: 'docket_mcp',
        priority: 'medium',
        project: 'DOCKET',
        status: 'backlog',
        title: 'Answer initialize for clients on the 2025 revisions',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 180,
        blocked_by: [],
        comments: [],
        description: 'The binary embeds web/dist at build time and serves it with ETags. Done when '
            + 'one binary serves the UI on a machine without Node.',
        estimate_minutes: 240,
        handle: 'docket_embed',
        labels: ['infra'],
        moves: [
            {
                actor: ACTOR_SELF,
                age_hours: 20,
                status: 'in_progress',
            },
        ],
        parent: undefined,
        priority: 'high',
        project: 'DOCKET',
        status: 'todo',
        title: 'Serve the web build from the Zig binary',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 170,
        blocked_by: ['docket_sqlite'],
        comments: [],
        description: 'Each change gets a sequence number. A tab that reconnects sends '
            + 'Last-Event-ID, and the server replays what it missed from a ring buffer.',
        estimate_minutes: 180,
        handle: 'docket_events',
        labels: ['feature'],
        moves: [],
        parent: undefined,
        priority: 'medium',
        project: 'DOCKET',
        status: 'backlog',
        title: 'Push changes to open tabs over server-sent events',
    },
    {
        actor: AGENT_CLAUDE,
        age_hours: 120,
        blocked_by: [],
        comments: [
            {
                actor: AGENT_CLAUDE,
                age_hours: 92,
                body: 'The fake and the server share one phrase list. Tests cover each phrase at '
                    + 'word boundaries.',
            },
        ],
        description: 'Titles stop at 72 characters and descriptions at 1,000. Em dashes, headings, '
            + 'bold markers, emoji, and filler phrases are rejected with the phrase quoted.',
        estimate_minutes: 120,
        handle: 'docket_rules',
        labels: ['agent'],
        moves: [
            {
                actor: AGENT_CLAUDE,
                age_hours: 100,
                status: 'in_progress',
            },
            {
                actor: AGENT_CLAUDE,
                age_hours: 90,
                status: 'done',
            },
        ],
        parent: undefined,
        priority: 'high',
        project: 'DOCKET',
        status: 'todo',
        title: 'Reject filler phrases and dashes on every write',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 110,
        blocked_by: ['docket_embed'],
        comments: [],
        description: 'Restart on failure and start at login. Bind 127.0.0.1 only, since there is '
            + 'no authentication yet.',
        estimate_minutes: 60,
        handle: 'docket_service',
        labels: ['infra'],
        moves: [],
        parent: undefined,
        priority: 'medium',
        project: 'DOCKET',
        status: 'backlog',
        title: 'Run docket as a systemd user service',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 100,
        blocked_by: [],
        comments: [],
        description: 'Reject a request whose Host is not localhost or 127.0.0.1, and reject '
            + 'cross-origin writes. Both checks block DNS rebinding against the local port.',
        estimate_minutes: 120,
        handle: 'docket_origin',
        labels: ['security'],
        moves: [],
        parent: undefined,
        priority: 'high',
        project: 'DOCKET',
        status: 'todo',
        title: 'Validate Host and Origin on every request',
    },
    {
        actor: AGENT_CODEX,
        age_hours: 80,
        blocked_by: [],
        comments: [
            {
                actor: AGENT_CODEX,
                age_hours: 30,
                body: 'Modern clients send clientInfo in every request. For older clients the '
                    + 'session ID carries the client name.',
            },
        ],
        description: 'Read clientInfo from each MCP request and store the client name on the event '
            + 'row beside the person.',
        estimate_minutes: 120,
        handle: 'docket_attribution',
        labels: ['agent'],
        moves: [
            {
                actor: AGENT_CODEX,
                age_hours: 60,
                status: 'in_progress',
            },
            {
                actor: AGENT_CODEX,
                age_hours: 28,
                status: 'in_review',
            },
        ],
        parent: undefined,
        priority: 'medium',
        project: 'DOCKET',
        status: 'todo',
        title: 'Record which agent made each change',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 60,
        blocked_by: [],
        comments: [],
        description: 'Feed random bytes and truncated requests into the parser. It answers 400 or '
            + '431 and never crashes.',
        estimate_minutes: 240,
        handle: 'docket_fuzz',
        labels: ['security'],
        moves: [],
        parent: undefined,
        priority: 'high',
        project: 'DOCKET',
        status: 'todo',
        title: 'Fuzz the HTTP request parser',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 50,
        blocked_by: [],
        comments: [],
        description: 'Measure the state response at 1,000 issues. Drop descriptions from it if '
            + 'they push it past one megabyte.',
        estimate_minutes: 120,
        handle: 'docket_bootstrap',
        labels: ['performance'],
        moves: [],
        parent: undefined,
        priority: 'low',
        project: 'DOCKET',
        status: 'backlog',
        title: 'Keep the state response under one megabyte',
    },
    {
        actor: AGENT_CLAUDE,
        age_hours: 45,
        blocked_by: [],
        comments: [],
        description: 'Press ? to list every shortcut, grouped by where it works.',
        estimate_minutes: 60,
        handle: 'docket_help',
        labels: ['ux'],
        moves: [
            {
                actor: AGENT_CLAUDE,
                age_hours: 40,
                status: 'done',
            },
        ],
        parent: undefined,
        priority: 'low',
        project: 'DOCKET',
        status: 'todo',
        title: 'Add a keyboard shortcut overlay',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 72,
        blocked_by: [],
        comments: [
            {
                actor: AGENT_CLAUDE,
                age_hours: 26,
                body: 'Reproduced: two refreshes 40 ms apart both send the old refresh token.',
            },
            {
                actor: ACTOR_SELF,
                age_hours: 24,
                body: 'Share one in-flight promise per session rather than locking.',
            },
        ],
        description: 'Two tabs refresh at once and the second request gets a 401, which signs the '
            + 'user out. Done when concurrent refreshes share one request.',
        estimate_minutes: 180,
        handle: 'web_refresh',
        labels: ['bug', 'security'],
        moves: [
            {
                actor: AGENT_CLAUDE,
                age_hours: 25,
                status: 'in_progress',
            },
        ],
        parent: undefined,
        priority: 'urgent',
        project: 'WEB',
        status: 'todo',
        title: 'Fix token refresh race between two tabs',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 96,
        blocked_by: [],
        comments: [],
        description: 'Every page fetches the project list again. Keep it for the session and '
            + 'refetch after a project changes.',
        estimate_minutes: 120,
        handle: 'web_cache',
        labels: ['performance'],
        moves: [],
        parent: undefined,
        priority: 'medium',
        project: 'WEB',
        status: 'todo',
        title: 'Cache the project list per session',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 300,
        blocked_by: [],
        comments: [],
        description: 'Settings open as a full page and lose the list scroll position. A side panel '
            + 'keeps the list in view.',
        estimate_minutes: 300,
        handle: 'web_settings',
        labels: ['ux'],
        moves: [],
        parent: undefined,
        priority: 'low',
        project: 'WEB',
        status: 'backlog',
        title: 'Move settings into a side panel',
    },
    {
        actor: AGENT_CURSOR,
        age_hours: 210,
        blocked_by: [],
        comments: [],
        description: 'A filter that matches nothing shows a blank table. Show the filter text and '
            + 'a button that clears it.',
        estimate_minutes: 60,
        handle: 'web_empty',
        labels: ['ux'],
        moves: [
            {
                actor: AGENT_CURSOR,
                age_hours: 190,
                status: 'done',
            },
        ],
        parent: undefined,
        priority: 'low',
        project: 'WEB',
        status: 'todo',
        title: 'Show an empty state when a filter matches nothing',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 66,
        blocked_by: [],
        comments: [],
        description: 'Closing a dialog moves focus to the page body, so the next arrow key scrolls '
            + 'the page instead of moving the selection.',
        estimate_minutes: 60,
        handle: 'web_focus',
        labels: ['bug', 'ux'],
        moves: [
            {
                actor: AGENT_CURSOR,
                age_hours: 40,
                status: 'in_progress',
            },
            {
                actor: AGENT_CURSOR,
                age_hours: 12,
                status: 'in_review',
            },
        ],
        parent: undefined,
        priority: 'medium',
        project: 'WEB',
        status: 'todo',
        title: 'Keep focus on the row after closing a dialog',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 150,
        blocked_by: [],
        comments: [],
        description: 'The chart library adds 180 KB to the first load. Load it when a chart '
            + 'scrolls into view.',
        estimate_minutes: 180,
        handle: 'web_charts',
        labels: ['performance'],
        moves: [],
        parent: undefined,
        priority: 'medium',
        project: 'WEB',
        status: 'todo',
        title: 'Lazy load the chart library',
    },
    {
        actor: AGENT_CODEX,
        age_hours: 18,
        blocked_by: [],
        comments: [],
        description: 'A display name with angle brackets renders as markup in the mention email. '
            + 'Escape it in the template.',
        estimate_minutes: 60,
        handle: 'web_escape',
        labels: ['bug', 'security'],
        moves: [],
        parent: undefined,
        priority: 'high',
        project: 'WEB',
        status: 'todo',
        title: 'Escape user names in notification emails',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 340,
        blocked_by: [],
        comments: [],
        description: 'Printing from dark mode wastes toner. Nobody has asked for it since.',
        estimate_minutes: undefined,
        handle: 'web_print',
        labels: ['ux'],
        moves: [
            {
                actor: ACTOR_SELF,
                age_hours: 200,
                status: 'canceled',
            },
        ],
        parent: undefined,
        priority: 'low',
        project: 'WEB',
        status: 'backlog',
        title: 'Support dark mode in the print stylesheet',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 230,
        blocked_by: [],
        comments: [],
        description: 'Arrow keys move between cells, Enter opens the row, and Escape returns to '
            + 'the table.',
        estimate_minutes: 240,
        handle: 'web_table',
        labels: ['feature', 'ux'],
        moves: [],
        parent: undefined,
        priority: 'medium',
        project: 'WEB',
        status: 'backlog',
        title: 'Add keyboard navigation to the data table',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 40,
        blocked_by: [],
        comments: [
            {
                actor: AGENT_CLAUDE,
                age_hours: 6,
                body: 'Retries wait 1, 2, then 4 seconds and stop after three failures.',
            },
        ],
        description: 'An upload that drops on a flaky connection is lost. Retry it with '
            + 'exponential backoff and show the attempt count.',
        estimate_minutes: 180,
        handle: 'web_upload',
        labels: ['feature'],
        moves: [
            {
                actor: AGENT_CLAUDE,
                age_hours: 8,
                status: 'in_progress',
            },
        ],
        parent: undefined,
        priority: 'high',
        project: 'WEB',
        status: 'todo',
        title: 'Retry failed uploads with backoff',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 60,
        blocked_by: [],
        comments: [],
        description: 'One customer exported 40,000 rows a minute last week. Allow 10 exports a '
            + 'minute per key and answer 429 with Retry-After.',
        estimate_minutes: 180,
        handle: 'api_rate',
        labels: ['security'],
        moves: [],
        parent: undefined,
        priority: 'high',
        project: 'API',
        status: 'todo',
        title: 'Rate limit the export endpoint',
    },
    {
        actor: AGENT_CODEX,
        age_hours: 260,
        blocked_by: [],
        comments: [],
        description: 'Paying a paid invoice answers 500. Answer 409 with the payment that settled '
            + 'it.',
        estimate_minutes: 60,
        handle: 'api_conflict',
        labels: ['bug'],
        moves: [
            {
                actor: AGENT_CODEX,
                age_hours: 250,
                status: 'done',
            },
        ],
        parent: undefined,
        priority: 'medium',
        project: 'API',
        status: 'todo',
        title: 'Return 409 when an invoice is already paid',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 90,
        blocked_by: [],
        comments: [],
        description: 'Offset paging skips rows when invoices are created during a walk. Page by '
            + 'created time and ID instead.',
        estimate_minutes: 300,
        handle: 'api_cursor',
        labels: ['feature', 'performance'],
        moves: [
            {
                actor: AGENT_CLAUDE,
                age_hours: 30,
                status: 'in_progress',
            },
        ],
        parent: undefined,
        priority: 'medium',
        project: 'API',
        status: 'todo',
        title: 'Paginate the invoice list with cursors',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 280,
        blocked_by: [],
        comments: [],
        description: 'The statement query scans every payment. An index on customer and date '
            + 'brings it from 900 ms to 4 ms.',
        estimate_minutes: 120,
        handle: 'api_index',
        labels: ['performance'],
        moves: [
            {
                actor: ACTOR_SELF,
                age_hours: 270,
                status: 'done',
            },
        ],
        parent: undefined,
        priority: 'high',
        project: 'API',
        status: 'todo',
        title: 'Index payments by customer and date',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 200,
        blocked_by: [],
        comments: [],
        description: 'Integrators guess at the signature format. Write down the header, the signed '
            + 'payload, and a verification example.',
        estimate_minutes: 120,
        handle: 'api_webhooks',
        labels: ['docs'],
        moves: [],
        parent: undefined,
        priority: 'low',
        project: 'API',
        status: 'backlog',
        title: 'Document the webhook signature scheme',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 190,
        blocked_by: ['api_webhooks'],
        comments: [],
        description: 'Three integrators still call it. Remove it after they move to v2 refunds.',
        estimate_minutes: 120,
        handle: 'api_refund',
        labels: [],
        moves: [],
        parent: undefined,
        priority: 'medium',
        project: 'API',
        status: 'backlog',
        title: 'Drop the v1 refund endpoint',
    },
    {
        actor: AGENT_CURSOR,
        age_hours: 36,
        blocked_by: [],
        comments: [],
        description: 'Support asks for the request ID on every ticket. Put it in the error body '
            + 'and the X-Request-ID header.',
        estimate_minutes: 60,
        handle: 'api_request_id',
        labels: ['feature'],
        moves: [],
        parent: undefined,
        priority: 'low',
        project: 'API',
        status: 'todo',
        title: 'Log request IDs in every error response',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 320,
        blocked_by: [],
        comments: [],
        description: 'Match each payout to its charges and refunds every night, and flag any '
            + 'payout that does not balance.',
        estimate_minutes: 480,
        handle: 'api_payouts',
        labels: ['feature'],
        moves: [],
        parent: undefined,
        priority: 'high',
        project: 'API',
        status: 'backlog',
        title: 'Reconcile payouts nightly',
    },
    {
        actor: ACTOR_SELF,
        age_hours: 30,
        blocked_by: [],
        comments: [
            {
                actor: AGENT_CODEX,
                age_hours: 5,
                body: 'A refund of 10.00 over 31 days prorates to 3.2258, and the code rounds half '
                    + 'down. Rounding half to even matches the ledger.',
            },
        ],
        description: 'Prorated refunds are off by one cent on about 3 percent of invoices. Round '
            + 'the way the ledger does.',
        estimate_minutes: 120,
        handle: 'api_rounding',
        labels: ['bug'],
        moves: [
            {
                actor: AGENT_CODEX,
                age_hours: 10,
                status: 'in_progress',
            },
            {
                actor: AGENT_CODEX,
                age_hours: 4,
                status: 'in_review',
            },
        ],
        parent: undefined,
        priority: 'urgent',
        project: 'API',
        status: 'todo',
        title: 'Fix rounding in prorated refunds',
    },
])


export function seed_apply(tracker: TrackerFake, now_ms: number): void {
    assert(Number.isSafeInteger(now_ms))
    assert(SEED_ISSUES.length <= ISSUE_COUNT_MAX)

    seed_projects(tracker, now_ms)
    seed_labels(tracker)

    const keys = seed_issues(tracker, now_ms)
    const operations = seed_operations(keys, now_ms).toSorted(seed_operation_compare)

    for (let index = 0; index < operations.length; index += 1) {
        const operation = operations[index]

        assert(operation !== undefined)

        seed_operation_apply(tracker, operation)
    }
}

function seed_draft(seed: SeedIssue, keys: ReadonlyMap<string, IssueKey>): IssueDraft {
    assert(seed.title.length > 0)
    assert(keys.size < SEED_ISSUES.length)

    return {
        blocked_by: seed.blocked_by.map((handle) => seed_key(keys, handle)),
        description: seed.description,
        estimate_minutes: seed.estimate_minutes,
        labels: seed.labels.map((name) => label_name_from(name)),
        parent: seed_parent(seed, keys),
        priority: seed.priority,
        project: project_key_from(seed.project),
        status: seed.status,
        title: seed.title,
    }
}

function seed_issues(tracker: TrackerFake, now_ms: number): ReadonlyMap<string, IssueKey> {
    assert(SEED_ISSUES.length <= ISSUE_COUNT_MAX)
    assert(Number.isSafeInteger(now_ms))

    const keys = new Map<string, IssueKey>()

    for (let index = 0; index < SEED_ISSUES.length; index += 1) {
        const seed = SEED_ISSUES[index]

        assert(seed !== undefined)
        assert(!keys.has(seed.handle))

        const at_ms = now_ms - (seed.age_hours * HOUR_MS)
        const draft = seed_draft(seed, keys)
        const result = tracker.issue_create_at(draft, actor_from(seed.actor), at_ms)

        assert(result.ok, `seed ${seed.handle} failed`)

        keys.set(seed.handle, result.value.key)
    }

    assert(keys.size === SEED_ISSUES.length)

    return keys
}

function seed_key(keys: ReadonlyMap<string, IssueKey>, handle: string): IssueKey {
    assert(handle.length > 0)
    assert(keys.size <= SEED_ISSUES.length)

    const key = keys.get(handle)

    assert(key !== undefined, `seed handle ${handle} comes before the issue it names`)

    return key
}

function seed_labels(tracker: TrackerFake): void {
    assert(SEED_LABELS.length <= LABEL_COUNT_MAX)
    assert(SEED_LABELS.length > 0)

    for (let index = 0; index < SEED_LABELS.length; index += 1) {
        const name = SEED_LABELS[index]

        assert(name !== undefined)

        const result = tracker.label_create_at(name)

        assert(result.ok, `seed label ${name} failed`)
    }
}

function seed_operation_apply(tracker: TrackerFake, operation: SeedOperation): void {
    assert(Number.isSafeInteger(operation.at_ms))
    assert(operation.key.length > 0)

    const { at_ms, comment, key, move } = operation

    if (move !== undefined) {
        const change = { field: 'status', value: move.status } as const
        const result = tracker.issue_change_at(key, change, actor_from(move.actor), at_ms)

        assert(result.ok, `seed move on ${key} failed`)

        return
    }

    assert(comment !== undefined)

    const result = tracker.comment_add_at(key, comment.body, actor_from(comment.actor), at_ms)

    assert(result.ok, `seed comment on ${key} failed`)
}

function seed_operation_compare(left: SeedOperation, right: SeedOperation): number {
    assert(Number.isSafeInteger(left.at_ms))
    assert(Number.isSafeInteger(right.at_ms))

    return left.at_ms - right.at_ms
}

function seed_operations(
    keys: ReadonlyMap<string, IssueKey>,
    now_ms: number,
): readonly SeedOperation[] {
    assert(keys.size === SEED_ISSUES.length)
    assert(Number.isSafeInteger(now_ms))

    const operations: SeedOperation[] = []

    for (let index = 0; index < SEED_ISSUES.length; index += 1) {
        const seed = SEED_ISSUES[index]

        assert(seed !== undefined)

        const key = seed_key(keys, seed.handle)

        for (let step = 0; step < seed.moves.length; step += 1) {
            const move = seed.moves[step]

            assert(move !== undefined)

            const at_ms = now_ms - (move.age_hours * HOUR_MS)

            operations.push({ at_ms, comment: undefined, key, move })
        }

        for (let step = 0; step < seed.comments.length; step += 1) {
            const comment = seed.comments[step]

            assert(comment !== undefined)

            const at_ms = now_ms - (comment.age_hours * HOUR_MS)

            operations.push({ at_ms, comment, key, move: undefined })
        }
    }

    return operations
}

function seed_parent(seed: SeedIssue, keys: ReadonlyMap<string, IssueKey>): IssueKey | undefined {
    assert(seed.handle.length > 0)
    assert(keys.size < SEED_ISSUES.length)

    if (seed.parent === undefined) return undefined

    return seed_key(keys, seed.parent)
}

function seed_projects(tracker: TrackerFake, now_ms: number): void {
    assert(SEED_PROJECTS.length <= PROJECT_COUNT_MAX)
    assert(Number.isSafeInteger(now_ms))

    for (let index = 0; index < SEED_PROJECTS.length; index += 1) {
        const seed = SEED_PROJECTS[index]

        assert(seed !== undefined)

        const at_ms = now_ms - (seed.age_hours * HOUR_MS)
        const result = tracker.project_create_at({ key: seed.key, name: seed.name }, at_ms)

        assert(result.ok, `seed project ${seed.key} failed`)
    }
}
