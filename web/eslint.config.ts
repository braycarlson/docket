import assert from 'node:assert/strict'
import css from '@eslint/css'
import javascript from '@eslint/js'
import json from '@eslint/json'
import html from '@html-eslint/eslint-plugin'
import html_parser from '@html-eslint/parser'
import stylistic from '@stylistic/eslint-plugin'
import { defineConfig } from 'eslint/config'
import regexp from 'eslint-plugin-regexp'
import solid from 'eslint-plugin-solid/configs/v2-strict'
import sonarjs from 'eslint-plugin-sonarjs'
import unicorn from 'eslint-plugin-unicorn'
import typescript from 'typescript-eslint'
import type { Linter } from 'eslint'


interface RuleSource {
    readonly rules?: Readonly<Record<string, object | undefined>>
}


const BLANK_LINE_COUNT_MAX = 2
const COLUMN_COUNT_MAX = 100
const FILE_LINE_COUNT_MAX = 1000
const FUNCTION_LINE_COUNT_MAX = 70
const INDENT_WIDTH = 4
const PARAMETER_COUNT_MAX = 7

const MEMBER_ORDER = Object.freeze([
    'signature',
    '#private-static-field',
    '#private-instance-field',
    'public-static-field',
    'public-instance-field',
    'constructor',
    '#private-static-method',
    '#private-instance-method',
    'public-static-method',
    'public-instance-method',
])

const NAMING = Object.freeze([
    {
        format: ['snake_case'],
        leadingUnderscore: 'forbid',
        selector: 'default',
        trailingUnderscore: 'forbid',
    },
    {
        format: null,
        selector: 'import',
    },
    {
        format: ['snake_case', 'UPPER_CASE'],
        selector: 'variable',
    },
    {
        filter: {
            match: true,
            regex: 'Context$',
        },
        format: ['PascalCase'],
        selector: 'variable',
    },
    {
        format: null,
        selector: 'objectLiteralProperty',
    },
    {
        format: null,
        selector: 'objectLiteralMethod',
    },
    {
        format: ['PascalCase'],
        selector: 'typeLike',
    },
    {
        custom: {
            match: true,
            regex: '^[A-Z][a-z]+',
        },
        format: ['PascalCase'],
        selector: 'typeParameter',
    },
])

const NAMING_COMPONENT = Object.freeze([
    ...NAMING,
    {
        format: ['snake_case', 'PascalCase'],
        selector: 'function',
    },
    {
        format: ['snake_case', 'PascalCase', 'UPPER_CASE'],
        selector: 'variable',
    },
])

const READONLY_TYPES_ALLOWED = Object.freeze([
    'AbortController',
    'Element',
    'Event',
    'FocusEvent',
    'History',
    'HTMLDialogElement',
    'HTMLDivElement',
    'HTMLElement',
    'HTMLFormElement',
    'HTMLInputElement',
    'HTMLTextAreaElement',
    'InputEvent',
    'KeyboardEvent',
    'Location',
    'MessageEvent',
    'MouseEvent',
    'PointerEvent',
    'PopStateEvent',
    'SubmitEvent',
])

const READONLY_TYPES_LOCAL = Object.freeze([
    'ChangeRecorder',
    'Fixture',
    'Random',
    'ServingWatch',
    'TrackerFake',
    'Workspace',
])

const READONLY_TYPES_NODE = Object.freeze([
    'ClientRequest',
    'IncomingMessage',
])

const RESTRICTED_SYNTAX = Object.freeze([
    {
        message: 'A do loop carries no bound. Use a for loop against an asserted maximum.',
        selector: 'DoWhileStatement',
    },
    {
        message: 'A for-in loop walks the prototype chain. Index into Object.keys instead.',
        selector: 'ForInStatement',
    },
    {
        message: 'A for-of loop hides its bound. Use an index loop against an asserted maximum.',
        selector: 'ForOfStatement',
    },
    {
        message: 'A for loop declares its index in the initializer.',
        selector: 'ForStatement:not([init])',
    },
    {
        message: 'A for loop carries its bound in the condition.',
        selector: 'ForStatement:not([test])',
    },
    {
        message: 'A for loop advances its index in the update.',
        selector: 'ForStatement:not([update])',
    },
    {
        message: 'An else if chain ends in else, so the negative space is handled.',
        selector: 'IfStatement > IfStatement.alternate:not([alternate])',
    },
    {
        message: 'A compound condition splits into nested if statements.',
        selector: 'IfStatement > LogicalExpression.test',
    },
    {
        message: 'A negated compound condition splits into nested if statements.',
        selector: 'IfStatement > UnaryExpression.test > LogicalExpression',
    },
    {
        message: 'A labeled statement is a goto.',
        selector: 'LabeledStatement',
    },
    {
        message: 'A while loop carries no bound. Use a for loop against an asserted maximum.',
        selector: 'WhileStatement',
    },
])

const SOLID_RULES_OFF = Object.freeze([
    'solid/no-array-handlers',
    'solid/no-proxy-apis',
])


export default defineConfig(
    {
        ignores: ['dist/', 'node_modules/'],
    },
    {
        linterOptions: {
            noInlineConfig: true,
            reportUnusedDisableDirectives: 'error',
            reportUnusedInlineConfigs: 'error',
        },
    },
    {
        extends: [
            javascript.configs.all,
            typescript.configs.all,
            stylistic.configs.all,
            unicorn.configs.all,
            regexp.configs['flat/all'],
            solid,
        ],
        files: ['**/*.ts', '**/*.tsx'],
        languageOptions: {
            parserOptions: {
                projectService: true,
                tsconfigRootDir: import.meta.dirname,
            },
        },
        plugins: {
            sonarjs,
        },
        rules: {
            ...rules_all(sonarjs, 'sonarjs'),
            ...rules_solid(),
            '@stylistic/brace-style': ['error', '1tbs', { allowSingleLine: false }],
            '@stylistic/comma-dangle': ['error', 'always-multiline'],
            '@stylistic/dot-location': ['error', 'property'],
            '@stylistic/indent': ['error', INDENT_WIDTH, { SwitchCase: 1 }],
            '@stylistic/indent-binary-ops': ['error', INDENT_WIDTH],
            '@stylistic/jsx-indent-props': ['error', INDENT_WIDTH],
            '@stylistic/lines-between-class-members': [
                'error',
                'always',
                { exceptAfterSingleLine: true },
            ],
            '@stylistic/max-len': [
                'error',
                {
                    code: COLUMN_COUNT_MAX,
                    ignoreComments: false,
                    ignoreRegExpLiterals: false,
                    ignoreStrings: false,
                    ignoreTemplateLiterals: false,
                    ignoreUrls: false,
                    tabWidth: INDENT_WIDTH,
                },
            ],
            '@stylistic/member-delimiter-style': [
                'error',
                {
                    multiline: { delimiter: 'none', requireLast: false },
                    singleline: { delimiter: 'semi', requireLast: false },
                },
            ],
            '@stylistic/multiline-ternary': ['error', 'always-multiline'],
            '@stylistic/no-extra-parens': ['error', 'all', { nestedBinaryExpressions: false }],
            '@stylistic/no-multiple-empty-lines': [
                'error',
                {
                    max: BLANK_LINE_COUNT_MAX,
                    maxBOF: 0,
                    maxEOF: 0,
                },
            ],
            '@stylistic/operator-linebreak': ['error', 'before', { overrides: { '=': 'after' } }],
            '@stylistic/padded-blocks': ['error', 'never'],
            '@stylistic/padding-line-between-statements': [
                'error',
                { blankLine: 'always', next: 'return', prev: '*' },
                { blankLine: 'any', next: 'return', prev: ['const', 'let', 'if'] },
                { blankLine: 'always', next: 'expression', prev: ['const', 'let'] },
                { blankLine: 'always', next: 'multiline-block-like', prev: '*' },
                { blankLine: 'always', next: '*', prev: 'multiline-block-like' },
                { blankLine: 'always', next: ['multiline-const', 'multiline-let'], prev: '*' },
                { blankLine: 'always', next: '*', prev: ['multiline-const', 'multiline-let'] },
            ],
            '@stylistic/quote-props': ['error', 'consistent-as-needed'],
            '@stylistic/quotes': ['error', 'single', { allowTemplateLiterals: 'never' }],
            '@stylistic/semi': ['error', 'never'],
            '@stylistic/space-before-function-paren': [
                'error',
                {
                    anonymous: 'always',
                    asyncArrow: 'always',
                    named: 'never',
                },
            ],
            '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
            '@typescript-eslint/max-params': ['error', { max: PARAMETER_COUNT_MAX }],
            '@typescript-eslint/member-ordering': [
                'error',
                {
                    default: {
                        memberTypes: MEMBER_ORDER,
                        order: 'alphabetically-case-insensitive',
                    },
                },
            ],
            '@typescript-eslint/naming-convention': ['error', ...NAMING],
            '@typescript-eslint/no-magic-numbers': [
                'error',
                {
                    detectObjects: false,
                    enforceConst: true,
                    ignore: [-1, 0, 1],
                    ignoreArrayIndexes: true,
                    ignoreEnums: false,
                    ignoreNumericLiteralTypes: true,
                    ignoreReadonlyClassProperties: false,
                    ignoreTypeIndexes: true,
                },
            ],
            '@typescript-eslint/no-use-before-define': [
                'error',
                {
                    classes: true,
                    enums: true,
                    functions: false,
                    ignoreTypeReferences: false,
                    typedefs: true,
                    variables: true,
                },
            ],
            '@typescript-eslint/prefer-for-of': 'off',
            '@typescript-eslint/prefer-readonly-parameter-types': [
                'error',
                {
                    allow: [
                        {
                            from: 'lib',
                            name: READONLY_TYPES_ALLOWED,
                        },
                        {
                            from: 'file',
                            name: READONLY_TYPES_LOCAL,
                        },
                        {
                            from: 'package',
                            name: READONLY_TYPES_NODE,
                            package: 'http',
                        },
                        {
                            from: 'package',
                            name: 'ChildProcessByStdio',
                            package: 'child_process',
                        },
                        {
                            from: 'package',
                            name: 'ProxyServer',
                            package: 'vite',
                        },
                    ],
                    checkParameterProperties: true,
                    ignoreInferredTypes: true,
                    treatMethodsAsReadonly: true,
                },
            ],
            '@typescript-eslint/restrict-template-expressions': [
                'error',
                {
                    allowAny: false,
                    allowBoolean: false,
                    allowNever: false,
                    allowNullish: false,
                    allowNumber: false,
                    allowRegExp: false,
                },
            ],
            '@typescript-eslint/strict-boolean-expressions': [
                'error',
                {
                    allowAny: false,
                    allowNullableBoolean: false,
                    allowNullableEnum: false,
                    allowNullableNumber: false,
                    allowNullableObject: false,
                    allowNullableString: false,
                    allowNumber: false,
                    allowString: false,
                },
            ],
            'camelcase': 'off',
            'curly': ['error', 'multi-line', 'consistent'],
            'func-style': ['error', 'declaration'],
            'max-lines': [
                'error',
                {
                    max: FILE_LINE_COUNT_MAX,
                    skipBlankLines: false,
                    skipComments: false,
                },
            ],
            'max-lines-per-function': [
                'error',
                {
                    IIFEs: true,
                    max: FUNCTION_LINE_COUNT_MAX,
                    skipBlankLines: false,
                    skipComments: false,
                },
            ],
            'max-statements': 'off',
            'no-duplicate-imports': [
                'error',
                {
                    allowSeparateTypeImports: true,
                    includeExports: true,
                },
            ],
            'no-restricted-exports': [
                'error',
                {
                    restrictDefaultExports: {
                        defaultFrom: true,
                        direct: true,
                        named: true,
                        namedFrom: true,
                        namespaceFrom: true,
                    },
                },
            ],
            'no-restricted-syntax': ['error', ...RESTRICTED_SYNTAX],
            'no-undefined': 'off',
            'no-void': ['error', { allowAsStatement: true }],
            'one-var': ['error', 'never'],
            'sonarjs/arrow-function-convention': 'off',
            'sonarjs/file-header': 'off',
            'sonarjs/function-name': 'off',
            'sonarjs/no-collapsible-if': 'off',
            'sonarjs/no-empty-test-file': 'off',
            'sonarjs/no-reference-error': 'off',
            'sonarjs/no-undefined-assignment': 'off',
            'sonarjs/shorthand-property-grouping': 'off',
            'sonarjs/variable-name': 'off',
            'sort-imports': ['error', { ignoreCase: true, ignoreDeclarationSort: true }],
            'sort-keys': ['error', 'asc', { caseSensitive: false, natural: false }],
            'unicorn/better-regex': 'off',
            'unicorn/consistent-arrow-return-style': 'off',
            'unicorn/consistent-class-member-order': 'off',
            'unicorn/filename-case': ['error', { case: 'snakeCase' }],
            'unicorn/no-for-loop': 'off',
            'unicorn/no-lonely-if': 'off',
            'unicorn/no-useless-undefined': 'off',
            'unicorn/prefer-combined-guards': 'off',
            'unicorn/prefer-continue': 'off',
            'unicorn/prefer-short-arrow-method': 'off',
            'unicorn/prefer-ternary': 'off',
        },
    },
    {
        files: ['**/*.tsx'],
        rules: {
            '@typescript-eslint/naming-convention': ['error', ...NAMING_COMPONENT],
        },
    },
    {
        files: ['**/*.test.ts'],
        rules: {
            '@typescript-eslint/no-magic-numbers': 'off',
            'sonarjs/no-empty-test-file': 'error',
        },
    },
    {
        files: ['tests/support/*.ts'],
        rules: {
            '@typescript-eslint/no-magic-numbers': 'off',
        },
    },
    {
        files: ['eslint.config.ts', 'vite.config.ts', 'vitest.server.config.ts'],
        rules: {
            '@typescript-eslint/naming-convention': 'off',
            'no-restricted-exports': 'off',
            'unicorn/filename-case': 'off',
            'unicorn/no-null': 'off',
        },
    },
    {
        extends: [
            unicorn.configs['recommended-css'],
        ],
        files: ['**/*.css'],
        language: 'css/css',
        plugins: {
            css,
        },
        rules: rules_all(css, 'css'),
    },
    {
        extends: [
            unicorn.configs['recommended-json'],
        ],
        files: ['**/*.json'],
        language: 'json/json',
        plugins: {
            json,
        },
        rules: {
            ...rules_all(json, 'json'),
            'unicorn/filename-case': ['error', { case: 'snakeCase' }],
        },
    },
    {
        extends: [
            html.configs['flat/all'],
            unicorn.configs['recommended-html'],
        ],
        files: ['**/*.html'],
        languageOptions: {
            parser: html_parser,
        },
        rules: {
            '@html-eslint/indent': ['error', INDENT_WIDTH],
            '@html-eslint/require-open-graph-protocol': 'off',
        },
    },
)


function is_rule_current(rule: object | undefined): boolean {
    assert.ok(rule === undefined || typeof rule === 'object')

    if (rule === undefined) return false

    const meta: unknown = Reflect.get(rule, 'meta')

    if (typeof meta !== 'object') return true
    if (meta === null) return true

    const deprecated: unknown = Reflect.get(meta, 'deprecated')

    return deprecated === undefined || deprecated === false
}

function rules_all(plugin: RuleSource, prefix: string): Linter.RulesRecord {
    assert.ok(prefix.length > 0)
    assert.ok(plugin.rules !== undefined)

    const { rules } = plugin
    const names = Object.keys(rules).filter((name) => is_rule_current(rules[name]))

    assert.ok(names.length > 0)

    return Object.fromEntries(names.map((name) => [`${prefix}/${name}`, 'error'] as const))
}

function rules_solid(): Linter.RulesRecord {
    const rules = rules_all(solid.plugins.solid, 'solid')

    for (let index = 0; index < SOLID_RULES_OFF.length; index += 1) {
        const name = SOLID_RULES_OFF[index]

        assert.ok(name !== undefined)
        assert.ok(Object.hasOwn(rules, name))

        rules[name] = 'off'
    }

    return rules
}
