import { describe, expect, test } from 'vitest'

import { assert, AssertionError } from '../lib/assert'
import {
    change_decode,
    issue_decode,
    problem_decode,
    refusal_decode,
    result_decode,
    snapshot_decode,
} from './tracker_wire'


const ISSUE_NUMBER = '"number":1'

const ISSUE_TEXT = '{"blocked_by":["WEB-2"],"closed_ms":null,"created_ms":1000,"description":"",'
    + '"estimate_minutes":90,"key":"WEB-1","labels":["bug"],"number":1,"parent":null,'
    + '"priority":"high","project":"WEB","status":"todo","title":"Retry failed uploads",'
    + '"updated_ms":2000}'

const ISSUES_MALFORMED = Object.freeze([
    ISSUE_TEXT.replace('"title":"Retry failed uploads",', ''),
    ISSUE_TEXT.replace('{', '{"extra":1,'),
    ISSUE_TEXT.replace(ISSUE_NUMBER, '"number":"1"'),
    ISSUE_TEXT.replace(ISSUE_NUMBER, '"number":-1'),
    ISSUE_TEXT.replace(ISSUE_NUMBER, '"number":1.5'),
    ISSUE_TEXT.replace('"status":"todo"', '"status":"later"'),
    ISSUE_TEXT.replace('"key":"WEB-1"', '"key":"web-1"'),
    ISSUE_TEXT.replace('"key":"WEB-1"', '"key":"API-1"'),
    ISSUE_TEXT.replace('"labels":["bug"]', '"labels":["Bug"]'),
    ISSUE_TEXT.replace('"title":"Retry failed uploads"', '"title":null'),
    '[]',
    'null',
])

const SNAPSHOT_TEXT = `{"issues":[${ISSUE_TEXT}],"labels":[],"projects":[],"sequence":3}`


describe('the issue decoder', () => {
    test('reads a server issue and turns each null into undefined', () => {
        expect(issue_decode(json_of(ISSUE_TEXT))).toStrictEqual({
            blocked_by: ['WEB-2'],
            closed_ms: undefined,
            created_ms: 1000,
            description: '',
            estimate_minutes: 90,
            key: 'WEB-1',
            labels: ['bug'],
            number: 1,
            parent: undefined,
            priority: 'high',
            project: 'WEB',
            status: 'todo',
            title: 'Retry failed uploads',
            updated_ms: 2000,
        })
    })

    test('refuses an issue that is missing, adds, or mistypes a member', () => {
        for (let index = 0; index < ISSUES_MALFORMED.length; index += 1) {
            const text = ISSUES_MALFORMED[index] ?? ''

            expect(() => issue_decode(json_of(text)), text).toThrow(AssertionError)
        }
    })
})

describe('the change and result decoders', () => {
    test('read every change kind and refuse an unknown one', () => {
        const deleted = json_of('{"key":"WEB-1","kind":"issue_deleted","sequence":4}')
        const label = json_of('{"kind":"label_deleted","name":"bug","sequence":5}')

        const deleted_expected = { key: 'WEB-1', kind: 'issue_deleted', sequence: 4 }
        const label_expected = { kind: 'label_deleted', name: 'bug', sequence: 5 }

        expect(change_decode(deleted)).toStrictEqual(deleted_expected)
        expect(change_decode(label)).toStrictEqual(label_expected)

        const unknown = json_of('{"key":"WEB-1","kind":"issue_archived","sequence":6}')
        const zero = json_of('{"key":"WEB-1","kind":"issue_deleted","sequence":0}')

        expect(() => change_decode(unknown)).toThrow(AssertionError)
        expect(() => change_decode(zero)).toThrow(AssertionError)
    })

    test('read a result envelope and refuse an unknown problem field', () => {
        const problem = '{"field":"title","message":"Title is empty."}'
        const failure = json_of(`{"ok":false,"problem":${problem}}`)
        const success = json_of(`{"ok":true,"value":${ISSUE_TEXT}}`)

        expect(result_decode(failure, issue_decode)).toStrictEqual({
            ok: false,
            problem: { field: 'title', message: 'Title is empty.' },
        })

        expect(result_decode(success, issue_decode).ok).toBe(true)

        const field = json_of('{"field":"colour","message":"Colour is wrong."}')
        const period = json_of('{"field":"title","message":"Title is empty"}')

        expect(() => problem_decode(field)).toThrow(AssertionError)
        expect(() => problem_decode(period)).toThrow(AssertionError)
    })

    test('read a snapshot and the server refusal shape', () => {
        const snapshot = snapshot_decode(json_of(SNAPSHOT_TEXT))

        expect(snapshot.issues).toHaveLength(1)
        expect(snapshot.sequence).toBe(3)
        expect(refusal_decode(json_of('{"error":"origin refused"}'))).toBe('origin refused')
        expect(refusal_decode(json_of('{"error":1}'))).toBeUndefined()
        expect(refusal_decode(json_of('{"error":"x","more":"y"}'))).toBeUndefined()
        expect(refusal_decode('<html>')).toBeUndefined()
    })
})


function json_of(text: string): unknown {
    assert(text.length > 0)

    const value: unknown = JSON.parse(text)

    assert(value !== undefined)

    return value
}
