import { INPUT_LENGTH_MAX, LISTENER_COUNT_MAX } from '../domain/limits'
import { TEXT_UNITS_MAX } from '../domain/text_rules'
import { assert } from '../lib/assert'
import { Listeners } from './listeners'
import {
    change_inputs,
    draft_inputs,
    encoding_problem,
    problem,
    result_failure,
    result_success,
} from './tracker_rules'
import {
    change_decode,
    comment_decode,
    detail_decode,
    issue_decode,
    issue_key_decode,
    label_decode,
    label_name_decode,
    project_decode,
    project_key_decode,
    refusal_decode,
    result_decode,
    snapshot_decode,
} from './tracker_wire'
import type {
    Comment,
    Issue,
    IssueKey,
    Label,
    LabelName,
    Project,
    ProjectKey,
} from '../domain/issue'
import type {
    IssueChange,
    IssueDetail,
    IssueDraft,
    ListenerID,
    ProblemField,
    ProjectDraft,
    Snapshot,
    Tracker,
    TrackerListener,
    TrackerResult,
} from './tracker'
import type { WireOperation } from './tracker_wire'


type Exchange =
    | {
        readonly message: string
        readonly ok: false
    }
    | {
        readonly ok: true
        readonly value: unknown
    }

interface ExchangeRequest {
    readonly body: string | undefined
    readonly path: string
}


const CONTENT_JSON = 'application/json'
const MESSAGE_UNREACHABLE = 'Could not reach the docket server.'
const PATH_API = '/api/'
const PATH_CHANGES = '/api/changes'
const PATH_ISSUES = '/api/issues/'
const PATH_OPERATIONS = '/api/operations'
const PATH_SNAPSHOT = '/api/snapshot'


export class TrackerHTTP implements Tracker {
    readonly #listeners = new Listeners()
    readonly #origin: string
    #sequence = 0
    #stream: EventSource | undefined = undefined

    public constructor(origin: string) {
        assert(origin.length > 0)
        assert(URL.canParse(origin), `${origin} is not an origin`)

        this.#origin = origin
    }

    async #exchange(request: ExchangeRequest): Promise<Exchange> {
        assert(request.path.startsWith(PATH_API))
        assert(request.body === undefined || request.body.length > 0)

        const url = new URL(request.path, this.#origin)
        const pending = response_guard(fetch(url.href, fetch_options(request.body)))

        return exchange_settle(pending)
    }

    async #operation<Value>(
        operation: WireOperation,
        field: ProblemField,
        decode: (value: unknown) => Value,
    ): Promise<TrackerResult<Value>> {
        assert(operation.kind.length > 0)
        assert(field.length > 0)

        const request = { body: JSON.stringify(operation), path: PATH_OPERATIONS }
        const pending = this.#exchange(request)

        return outcome_settle(pending, field, decode)
    }

    async #snapshot_settle(
        pending: Promise<TrackerResult<Snapshot>>,
    ): Promise<TrackerResult<Snapshot>> {
        const result = await pending

        assert(result.ok || result.problem.message.length > 0)
        assert(this.#sequence >= 0)

        if (!result.ok) return result

        this.#sequence = result.value.sequence
        this.#stream_close()

        if (this.#listeners.count() > 0) this.#stream_open()

        return result
    }

    #stream_change(event: MessageEvent<unknown>): void {
        assert(typeof event.data === 'string', 'a change arrived without text')
        assert(this.#stream !== undefined)

        const value: unknown = JSON.parse(event.data)
        const change = change_decode(value)

        if (change.sequence <= this.#sequence) return

        this.#sequence = change.sequence
        this.#listeners.changed(change)
    }

    #stream_close(): void {
        assert(this.#sequence >= 0)
        assert(Number.isSafeInteger(this.#sequence))

        if (this.#stream === undefined) return

        this.#stream.close()
        this.#stream = undefined
    }

    #stream_open(): void {
        assert(this.#stream === undefined)
        assert(this.#listeners.count() > 0)

        const url = new URL(PATH_CHANGES, this.#origin)

        url.searchParams.set('after', String(this.#sequence))

        const stream = new EventSource(url)

        stream.addEventListener('message', this.#stream_change.bind(this))
        stream.addEventListener('reset', this.#stream_reset.bind(this))
        this.#stream = stream
    }

    #stream_reset(): void {
        assert(this.#stream !== undefined)
        assert(this.#listeners.count() > 0)

        this.#listeners.reset()
    }

    public async comment_add(key: IssueKey, body: string): Promise<TrackerResult<Comment>> {
        assert(key.length > 0)
        assert(body.length <= TEXT_UNITS_MAX)

        const operation: WireOperation = { body, issue: key, kind: 'comment_add' }
        const broken = encoding_problem([{ field: 'comment', text: body }])

        if (broken !== undefined) return result_failure(broken)

        return this.#operation(operation, 'comment', comment_decode)
    }

    public async issue_change(key: IssueKey, change: IssueChange): Promise<TrackerResult<Issue>> {
        assert(key.length > 0)
        assert(change.field.length > 0)

        const operation: WireOperation = { change, issue: key, kind: 'issue_change' }
        const broken = encoding_problem(change_inputs(change))

        if (broken !== undefined) return result_failure(broken)

        return this.#operation(operation, 'issue', issue_decode)
    }

    public async issue_create(draft: IssueDraft): Promise<TrackerResult<Issue>> {
        assert(draft.project.length > 0)
        assert(draft.title.length <= TEXT_UNITS_MAX)

        const operation: WireOperation = { draft, kind: 'issue_create' }
        const broken = encoding_problem(draft_inputs(draft))

        if (broken !== undefined) return result_failure(broken)

        return this.#operation(operation, 'issue', issue_decode)
    }

    public async issue_delete(key: IssueKey): Promise<TrackerResult<IssueKey>> {
        assert(key.length > 0)
        assert(key.length <= INPUT_LENGTH_MAX)

        const operation: WireOperation = { issue: key, kind: 'issue_delete' }

        return this.#operation(operation, 'issue', issue_key_decode)
    }

    public async issue_detail(key: IssueKey): Promise<TrackerResult<IssueDetail>> {
        assert(key.length > 0)
        assert(key.length <= INPUT_LENGTH_MAX)

        const request = { body: undefined, path: PATH_ISSUES + encodeURIComponent(key) }
        const pending = this.#exchange(request)

        return outcome_settle(pending, 'issue', detail_decode)
    }

    public async label_create(name: string): Promise<TrackerResult<Label>> {
        assert(name.length <= TEXT_UNITS_MAX)
        assert(this.#sequence >= 0)

        const operation: WireOperation = { kind: 'label_create', name }
        const broken = encoding_problem([{ field: 'label', text: name }])

        if (broken !== undefined) return result_failure(broken)

        return this.#operation(operation, 'label', label_decode)
    }

    public async label_delete(name: LabelName): Promise<TrackerResult<LabelName>> {
        assert(name.length > 0)
        assert(name.length <= INPUT_LENGTH_MAX)

        const operation: WireOperation = { kind: 'label_delete', name }

        return this.#operation(operation, 'label', label_name_decode)
    }

    public listen(listener: TrackerListener): ListenerID {
        assert(this.#sequence >= 0)
        assert(this.#listeners.count() < LISTENER_COUNT_MAX)

        return this.#listeners.add(listener)
    }

    public async project_create(draft: ProjectDraft): Promise<TrackerResult<Project>> {
        assert(draft.key.length <= TEXT_UNITS_MAX)
        assert(draft.name.length <= TEXT_UNITS_MAX)

        const { key, name } = draft
        const operation: WireOperation = { key, kind: 'project_create', name }

        const broken = encoding_problem([
            { field: 'project_key', text: key },
            { field: 'project_name', text: name },
        ])

        if (broken !== undefined) return result_failure(broken)

        return this.#operation(operation, 'project', project_decode)
    }

    public async project_delete(key: ProjectKey): Promise<TrackerResult<ProjectKey>> {
        assert(key.length > 0)
        assert(key.length <= INPUT_LENGTH_MAX)

        const operation: WireOperation = { key, kind: 'project_delete' }

        return this.#operation(operation, 'project', project_key_decode)
    }

    public async project_rename(key: ProjectKey, name: string): Promise<TrackerResult<Project>> {
        assert(key.length > 0)
        assert(name.length <= TEXT_UNITS_MAX)

        const operation: WireOperation = { key, kind: 'project_rename', name }
        const broken = encoding_problem([{ field: 'project_name', text: name }])

        if (broken !== undefined) return result_failure(broken)

        return this.#operation(operation, 'project', project_decode)
    }

    public async snapshot(): Promise<TrackerResult<Snapshot>> {
        assert(this.#sequence >= 0)
        assert(Number.isSafeInteger(this.#sequence))

        const pending = this.#exchange({ body: undefined, path: PATH_SNAPSHOT })

        return this.#snapshot_settle(snapshot_read(pending))
    }

    public unlisten(id: ListenerID): void {
        assert(id >= 0)
        assert(this.#listeners.count() > 0)

        this.#listeners.remove(id)

        if (this.#listeners.count() === 0) this.#stream_close()

        assert(this.#listeners.count() > 0 || this.#stream === undefined)
    }
}


function body_parse(response: Response, text: string): unknown {
    assert(response.bodyUsed)
    assert(typeof text === 'string')

    const type = response.headers.get('content-type') ?? ''

    if (!type.startsWith(CONTENT_JSON)) return text

    const value: unknown = JSON.parse(text)

    return value
}

async function exchange_read(response: Response, pending: Promise<string>): Promise<Exchange> {
    const text = await pending

    assert(response.bodyUsed)
    assert(Number.isSafeInteger(response.status))

    const value = body_parse(response, text)

    if (response.ok) return { ok: true, value }

    return { message: refusal_message(value, response.status), ok: false }
}

async function exchange_settle(pending: Promise<Response | undefined>): Promise<Exchange> {
    const response = await pending

    assert(MESSAGE_UNREACHABLE.endsWith('.'))

    if (response === undefined) return { message: MESSAGE_UNREACHABLE, ok: false }

    assert(!response.bodyUsed)

    return exchange_read(response, response.text())
}

function fetch_options(body: string | undefined): RequestInit {
    assert(body === undefined || body.length > 0)
    assert(CONTENT_JSON.length > 0)

    if (body === undefined) return { method: 'GET' }

    return { body, headers: { 'content-type': CONTENT_JSON }, method: 'POST' }
}

async function outcome_settle<Value>(
    pending: Promise<Exchange>,
    field: ProblemField,
    decode: (value: unknown) => Value,
): Promise<TrackerResult<Value>> {
    const exchange = await pending

    assert(exchange.ok || exchange.message.endsWith('.'))
    assert(field.length > 0)

    if (!exchange.ok) return result_failure(problem(field, exchange.message))

    return result_decode(exchange.value, decode)
}

async function snapshot_read(pending: Promise<Exchange>): Promise<TrackerResult<Snapshot>> {
    const exchange = await pending

    assert(exchange.ok || exchange.message.endsWith('.'))
    assert(PATH_SNAPSHOT.startsWith(PATH_API))

    if (!exchange.ok) return result_failure(problem('issue', exchange.message))

    return result_success(snapshot_decode(exchange.value))
}

function refusal_message(value: unknown, status: number): string {
    assert(value !== undefined)
    assert(Number.isSafeInteger(status))
    assert(status > 0)

    const code = String(status)
    const reason = refusal_decode(value)

    if (reason === undefined) return `docket refused the request (${code}).`

    return `docket refused the request (${code} ${reason}).`
}

async function response_guard(pending: Promise<Response>): Promise<Response | undefined> {
    try {
        return await pending
    } catch (error) {
        if (error instanceof TypeError) return undefined
        if (Error.isError(error)) throw error

        throw new Error('fetch rejected with a value that is not an error', { cause: error })
    }
}
