import { assert } from '../lib/assert'
import {
    INPUT_LENGTH_MAX,
    ISSUE_NUMBER_MAX,
    PROJECT_KEY_LENGTH_MAX,
    PROJECT_KEY_LENGTH_MIN,
} from './limits'
import type { IssueKey, ProjectKey } from './issue'


export interface IssueKeyParts {
    readonly number: number
    readonly project: ProjectKey
}


const ISSUE_KEY_LENGTH_MAX = 14
const ISSUE_KEY_PATTERN = /^(?<project>[A-Z][\dA-Z]{1,5})-(?<number>[1-9]\d{0,6})$/v
const PROJECT_KEY_PATTERN = /^[A-Z][\dA-Z]{1,5}$/v


export function is_issue_key(text: string): text is IssueKey {
    assert(text.length <= INPUT_LENGTH_MAX)
    assert(ISSUE_KEY_PATTERN.flags.includes('v'))

    if (text.length > ISSUE_KEY_LENGTH_MAX) return false

    return ISSUE_KEY_PATTERN.test(text)
}

export function is_project_key(text: string): text is ProjectKey {
    assert(text.length <= INPUT_LENGTH_MAX)
    assert(PROJECT_KEY_PATTERN.flags.includes('v'))

    if (text.length < PROJECT_KEY_LENGTH_MIN) return false
    if (text.length > PROJECT_KEY_LENGTH_MAX) return false

    return PROJECT_KEY_PATTERN.test(text)
}

export function issue_key_format(project: ProjectKey, number: number): IssueKey {
    assert(Number.isSafeInteger(number))
    assert(number >= 1)
    assert(number <= ISSUE_NUMBER_MAX)

    const text = `${project}-${String(number)}`

    assert(is_issue_key(text))

    return text
}

export function issue_key_from(text: string): IssueKey {
    assert(text.length <= INPUT_LENGTH_MAX)
    assert(is_issue_key(text), `${text} is not an issue key`)

    return text
}

export function issue_key_parse(text: string): IssueKeyParts | undefined {
    assert(text.length <= INPUT_LENGTH_MAX)
    assert(ISSUE_KEY_PATTERN.flags.includes('v'))

    const match = ISSUE_KEY_PATTERN.exec(text)
    const project = match?.groups?.['project']

    if (project === undefined) return undefined
    if (!is_project_key(project)) return undefined

    const digits = match?.groups?.['number']

    if (digits === undefined) return undefined

    const number = Number(digits)

    assert(Number.isSafeInteger(number))
    assert(number <= ISSUE_NUMBER_MAX)

    return { number, project }
}

export function project_key_from(text: string): ProjectKey {
    assert(text.length <= INPUT_LENGTH_MAX)
    assert(is_project_key(text), `${text} is not a project key`)

    return text
}
