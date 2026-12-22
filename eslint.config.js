import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['**/dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-useless-catch': 'warn',
      'react-hooks/exhaustive-deps': 'warn',
      // Pages load their data in effects throughout; the rule only flags an extra render.
      'react-hooks/set-state-in-effect': 'warn',
      'react-refresh/only-export-components': 'off',
      '@typescript-eslint/ban-ts-comment': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { caughtErrorsIgnorePattern: '^_' }],
      'no-empty': 'warn',
    }
  },
])
