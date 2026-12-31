import { createMemo, For, Match, Switch } from 'solid-js'
import type { Accessor } from 'solid-js'
import type { JSX } from '@solidjs/web'

import { markdown_parse } from '../domain/markdown'
import { assert } from '../lib/assert'
import type { MarkdownBlock, MarkdownItem } from '../domain/markdown'
import type { MarkdownSpan } from '../domain/markdown_inline'


type CodeBlock = Extract<MarkdownBlock, { readonly kind: 'code' }>

type ListBlock = Extract<MarkdownBlock, { readonly kind: 'list' }>

type TextBlock = Extract<MarkdownBlock, { readonly kind: 'paragraph' | 'quote' }>

interface MarkdownViewProperties {
    readonly text: string
}

interface MarkdownBlockProperties {
    readonly block: MarkdownBlock
}

interface MarkdownItemProperties {
    readonly item: MarkdownItem
}

interface MarkdownSpanProperties {
    readonly span: MarkdownSpan
}

interface MarkdownSpansProperties {
    readonly spans: readonly MarkdownSpan[]
}


export function MarkdownView(properties: MarkdownViewProperties): JSX.Element {
    const blocks = createMemo(() => markdown_parse(properties.text))

    return (
        <div class="markdown">
            <For each={blocks()}>{block_render}</For>
        </div>
    )
}

function block_code(block: MarkdownBlock): CodeBlock | undefined {
    assert(block.kind.length > 0)

    if (block.kind !== 'code') return undefined

    return block
}

function block_list(block: MarkdownBlock, is_ordered: boolean): ListBlock | undefined {
    assert(block.kind.length > 0)

    if (block.kind !== 'list') return undefined
    if (block.is_ordered !== is_ordered) return undefined

    return block
}

function block_render(block: MarkdownBlock): JSX.Element {
    return <MarkdownBlockView block={block} />
}

function block_text(block: MarkdownBlock, kind: TextBlock['kind']): TextBlock | undefined {
    assert(block.kind.length > 0)
    assert(kind.length > 0)

    if (block.kind !== kind) return undefined

    return block
}

function code_language(block: CodeBlock): string | undefined {
    assert(!block.language.includes(' '))

    if (block.language.length === 0) return undefined

    return block.language
}

function code_render(block: Accessor<CodeBlock>): JSX.Element {
    return (
        <pre class="markdown-code" data-language={code_language(block())}>
            <code>{block().text}</code>
        </pre>
    )
}

function item_render(item: MarkdownItem): JSX.Element {
    return <MarkdownItemView item={item} />
}

function list_ordered_render(block: Accessor<ListBlock>): JSX.Element {
    return (
        <ol class="markdown-list" role="list">
            <For each={block().items}>{item_render}</For>
        </ol>
    )
}

function list_unordered_render(block: Accessor<ListBlock>): JSX.Element {
    return (
        <ul class="markdown-list" role="list">
            <For each={block().items}>{item_render}</For>
        </ul>
    )
}

function MarkdownBlockView(properties: MarkdownBlockProperties): JSX.Element {
    return (
        <Switch fallback={<hr class="markdown-rule" />}>
            <Match when={block_code(properties.block)}>{code_render}</Match>
            <Match when={block_list(properties.block, true)}>{list_ordered_render}</Match>
            <Match when={block_list(properties.block, false)}>{list_unordered_render}</Match>
            <Match when={block_text(properties.block, 'paragraph')}>{paragraph_render}</Match>
            <Match when={block_text(properties.block, 'quote')}>{quote_render}</Match>
        </Switch>
    )
}

function MarkdownItemView(properties: MarkdownItemProperties): JSX.Element {
    return (
        <li class="markdown-item" data-depth={properties.item.depth}>
            <span aria-hidden="true" class="markdown-marker">{properties.item.marker}</span>
            <span class="markdown-item-text">
                <MarkdownSpansView spans={properties.item.spans} />
            </span>
        </li>
    )
}

function MarkdownSpansView(properties: MarkdownSpansProperties): JSX.Element {
    return <For each={properties.spans}>{span_render}</For>
}

function MarkdownSpanView(properties: MarkdownSpanProperties): JSX.Element {
    return (
        <Switch fallback={<span class={span_class(properties.span)}>{properties.span.text}</span>}>
            <Match when={properties.span.kind === 'code'}>
                <code class={['markdown-inline-code', span_class(properties.span)]}>
                    {properties.span.text}
                </code>
            </Match>
            <Match when={span_link(properties.span)}>{link_render}</Match>
        </Switch>
    )
}

function link_render(span: Accessor<MarkdownSpan>): JSX.Element {
    return (
        <a
            class={['markdown-link', span_class(span())]}
            href={span().href}
            rel="noopener noreferrer"
            target="_blank"
        >
            {span().text}
        </a>
    )
}

function paragraph_render(block: Accessor<TextBlock>): JSX.Element {
    return (
        <p class="markdown-paragraph">
            <MarkdownSpansView spans={block().spans} />
        </p>
    )
}

function quote_render(block: Accessor<TextBlock>): JSX.Element {
    return (
        <blockquote class="markdown-quote">
            <MarkdownSpansView spans={block().spans} />
        </blockquote>
    )
}

function span_class(span: MarkdownSpan): JSX.ClassValue {
    assert(span.text.length > 0)
    assert(span.kind !== 'link' || span.href !== undefined)

    return { 'is-emphasis': span.is_emphasis, 'is-strike': span.is_strike }
}

function span_link(span: MarkdownSpan): MarkdownSpan | undefined {
    assert(span.text.length > 0)

    if (span.kind !== 'link') return undefined

    assert(span.href !== undefined)

    return span
}

function span_render(span: MarkdownSpan): JSX.Element {
    return <MarkdownSpanView span={span} />
}
