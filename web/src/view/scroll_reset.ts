import { assert } from '../lib/assert'
import type { IssueKey } from '../domain/issue'


export interface ScrollReset {
    readonly element: HTMLDivElement | undefined
    readonly key: IssueKey | undefined
}


export function scroll_reset(reset: ScrollReset): void {
    assert(reset.key === undefined || reset.key.length > 0)

    if (reset.element === undefined) return

    reset.element.scrollTop = 0

    assert(reset.element.scrollTop === 0)
}
