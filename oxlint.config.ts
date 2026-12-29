import { defineConfig } from 'oxlint';

export default defineConfig({
  plugins: ['eslint', 'oxc', 'import'],
  env: {
    browser: true,
    es2024: true,
  },
  globals: {
    chrome: 'readonly',
  },
  rules: {
    eqeqeq: ['error', 'always', { null: 'ignore' }],
    'no-debugger': 'error',
    'import/no-cycle': 'error',
  },
  overrides: [
    {
      files: ['tests/**/*.test.js'],
      env: {
        node: true,
      },
    },
  ],
});
