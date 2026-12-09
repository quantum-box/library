import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import { noYMapSet } from './eslint/no-y-map-set.js'

export default defineConfig([
  globalIgnores(['dist', '.wrangler', 'storybook-static', 'test-results', 'playwright-report', '**/target/**', 'workers/*/build/**']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/**/*.test.ts',
      'src/**/*.test.tsx',
      'src/**/*.spec.ts',
      'src/**/*.spec.tsx',
      'src/**/*.stories.ts',
      'src/**/*.stories.tsx',
      'src/lib/yjs/setIfChanged.ts',
    ],
    plugins: {
      library: {
        rules: {
          'no-y-map-set': noYMapSet,
        },
      },
    },
    languageOptions: {
      parserOptions: {
        projectService: {},
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      'library/no-y-map-set': 'error',
    },
  },
])
