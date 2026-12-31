import { defineConfig } from 'vitest/config'


const TIMEOUT_MS = 120_000


export default defineConfig({
    test: {
        environment: 'node',
        execArgv: ['--experimental-eventsource'],
        include: ['tests/**/*.server.test.ts'],
        pool: 'forks',
        testTimeout: TIMEOUT_MS,
    },
})
