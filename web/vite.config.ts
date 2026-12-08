import assert from 'node:assert/strict'
import solid from '@solidjs/vite-plugin'
import { defineConfig } from 'vitest/config'
import type { ClientRequest, IncomingMessage } from 'node:http'
import type { ProxyOptions } from 'vite'


type ProxyServer = Parameters<NonNullable<ProxyOptions['configure']>>[0]


const HOST = '127.0.0.1'
const PORT_DEV = 5173
const PORT_PREVIEW = 4173
const SERVER_ORIGIN = 'http://127.0.0.1:4747'

const ORIGINS_OWN = Object.freeze([
    `http://${HOST}:${String(PORT_DEV)}`,
    `http://localhost:${String(PORT_DEV)}`,
    `http://${HOST}:${String(PORT_PREVIEW)}`,
    `http://localhost:${String(PORT_PREVIEW)}`,
])


export default defineConfig({
    build: {
        target: 'esnext',
    },
    plugins: [solid()],
    preview: {
        host: HOST,
        port: PORT_PREVIEW,
        proxy: proxy_routes(),
        strictPort: true,
    },
    server: {
        host: HOST,
        port: PORT_DEV,
        proxy: proxy_routes(),
        strictPort: true,
    },
    ssr: {
        resolve: {
            conditions: ['browser', 'import', 'default'],
        },
    },
    test: {
        environment: 'node',
        include: ['src/**/*.test.ts'],
        server: {
            deps: {
                inline: [/solid-js/v],
            },
        },
    },
})


function origin_rewrite(request: ClientRequest, incoming: IncomingMessage): void {
    assert.ok(request.path.startsWith('/'))
    assert.ok(incoming.url?.startsWith('/') === true)

    const { origin } = incoming.headers

    if (origin === undefined) return
    if (!ORIGINS_OWN.includes(origin)) return

    request.setHeader('origin', SERVER_ORIGIN)
}

function proxy_configure(proxy: ProxyServer): void {
    assert.ok(typeof proxy.on === 'function')
    assert.ok(SERVER_ORIGIN.startsWith('http://'))

    proxy.on('proxyReq', origin_rewrite)
}

function proxy_routes(): Record<string, ProxyOptions> {
    assert.ok(URL.canParse(SERVER_ORIGIN))
    assert.ok(ORIGINS_OWN.every((origin) => URL.canParse(origin)))

    const route: ProxyOptions = {
        changeOrigin: true,
        configure: proxy_configure,
        target: SERVER_ORIGIN,
    }

    return { '/api': route, '/mcp': route }
}
