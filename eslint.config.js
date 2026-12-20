import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';

export default tseslint.config(
  { ignores: ['dist', 'dev-dist', 'node_modules', 'public/vendor', 'playwright-report', 'test-results', 'coverage', '.cache'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser, ...globals.worker } },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      // Model output and OCR text are untrusted: never inject them as HTML.
      'no-restricted-syntax': [
        'error',
        { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: 'Never render untrusted text as HTML.' },
        { selector: "AssignmentExpression[left.property.name='innerHTML']", message: 'Never render untrusted text as HTML.' },
        { selector: "AssignmentExpression[left.property.name='outerHTML']", message: 'Never render untrusted text as HTML.' },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'navigator', property: 'userAgent', message: 'Feature-detect; never browser-sniff.' },
        { object: 'navigator', property: 'vendor', message: 'Feature-detect; never browser-sniff.' },
      ],
    },
  },
  {
    files: ['scripts/**/*.ts', 'tests/**/*.ts', 'e2e/**/*.ts', '*.config.{ts,js}'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-console': 'off',
    },
  },
);
