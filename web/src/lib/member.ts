import { assert } from './assert'


const MEMBER_COUNT_MAX = 16
const MEMBER_TEXT_LENGTH_MAX = 256


export function is_member<Member extends string>(
    members: readonly Member[],
    text: string,
): text is Member {
    assert(text.length <= MEMBER_TEXT_LENGTH_MAX)
    assert(members.length > 0)
    assert(members.length <= MEMBER_COUNT_MAX)

    const names = new Set<string>(members)

    return names.has(text)
}

export function member_parse<Member extends string>(
    members: readonly Member[],
    text: string,
): Member | undefined {
    assert(text.length <= MEMBER_TEXT_LENGTH_MAX)
    assert(members.length > 0)

    if (is_member(members, text)) return text

    return undefined
}
