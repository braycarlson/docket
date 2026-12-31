export class AssertionError extends Error {
    public override name = 'AssertionError'
}


const MESSAGE_DEFAULT = 'an assertion failed'


export function assert(is_satisfied: boolean, message?: string): asserts is_satisfied {
    if (is_satisfied) return

    throw new AssertionError(message_or_default(message))
}

export function fail(message: string): never {
    throw new AssertionError(message)
}

export function unreachable(value: never): never {
    throw new AssertionError(`an unreachable branch ran with ${JSON.stringify(value)}`)
}

function message_or_default(message: string | undefined): string {
    if (message === undefined) return MESSAGE_DEFAULT

    return message
}
