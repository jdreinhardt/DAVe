import eslint from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import eslintReact from '@eslint-react/eslint-plugin';
import reactHooks from 'eslint-plugin-react-hooks';

// eslint-react carries its own copies of the hooks rules, and its conflict preset
// switches react-hooks off in their favour. We want the reverse: react-hooks is the
// React team's reference for the compiler rules. So mirror that preset onto
// eslint-react's rule names, and each problem is reported once, by react-hooks.
const eslintReactHooksDuplicatesOff = Object.fromEntries(
  Object.keys(eslintReact.configs['disable-conflict-eslint-plugin-react-hooks'].rules).map(
    (rule) => [rule.replace(/^react-hooks\//, '@eslint-react/'), 'off'],
  ),
);

export default defineConfig(
  eslint.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['packages/frontend/src/**/*.{ts,tsx}'],
    extends: [eslintReact.configs['recommended-typescript'], reactHooks.configs.flat.recommended],
    rules: {
      ...eslintReactHooksDuplicatesOff,
      // New React Compiler rules in react-hooks 7. They flag existing patterns
      // (setState in effects, ref reads during render) that need individual
      // review rather than a bulk rewrite, so they start as warnings.
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
    },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    ignores: ['**/dist/**', '**/build/**', '**/node_modules/**'],
  },
);
