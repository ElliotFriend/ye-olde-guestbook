import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
    // Compiles runes in .svelte.ts modules.
    plugins: [svelte()],
    resolve: {
        alias: [
            {
                find: /^#lib\/(.*)$/,
                replacement: fileURLToPath(new URL('./src/lib/', import.meta.url)) + '$1',
            },
            {
                // Test only: the kit's package.json `exports` does not expose dist/kit/*.
                find: /^smart-account-kit-internal\/(.*)$/,
                replacement:
                    fileURLToPath(
                        new URL('./node_modules/smart-account-kit/dist/', import.meta.url),
                    ) + '$1',
            },
        ],
    },
    test: {
        environment: 'node',
        include: ['src/**/*.test.ts'],
    },
});
