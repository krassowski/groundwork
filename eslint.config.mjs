import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';
import prettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import jupyterPlugin from '@jupyter/eslint-plugin';

const TESTS = [
  'src/__tests__/**/*.ts',
  'src/__tests__/**/*.tsx',
  'ui-tests/**/*.ts'
];

export default defineConfig([
  globalIgnores(['node_modules', 'dist', 'coverage', '**/*.js', '**/*.d.ts']),
  {
    linterOptions: {
      reportUnusedDisableDirectives: 'error'
    }
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    plugins: {
      jupyter: jupyterPlugin
    }
  },
  jupyterPlugin.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.es2015,
        ...globals.node
      },
      parserOptions: {
        project: 'tsconfig.json',
        tsconfigRootDir: import.meta.dirname,
        sourceType: 'module'
      }
    },
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        {
          selector: 'interface',
          format: ['PascalCase'],
          custom: {
            regex: '^I[A-Z]',
            match: true
          }
        }
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { args: 'none', ignoreRestSiblings: true }
      ],
      '@typescript-eslint/no-namespace': 'off',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { considerDefaultExhaustiveForUnions: true }
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'separate-type-imports' }
      ],
      '@typescript-eslint/no-floating-promises': [
        'error',
        { ignoreVoid: true }
      ],
      eqeqeq: 'error',
      'jupyter/command-described-by': 'error',
      'jupyter/plugin-description': 'error',
      'jupyter/require-signal-cleanup': 'error',
      'jupyter/prefer-signal-this-arg': 'error',
      'jupyter/no-untranslated-string': 'error'
    }
  },
  {
    files: TESTS,
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      'jupyter/command-described-by': 'off',
      'jupyter/no-untranslated-string': 'off',
      'jupyter/require-disposable-ownership': 'off',
      'jupyter/require-signal-cleanup': 'off'
    }
  },
  {
    files: ['src/__tests__/**/*.ts', 'src/__tests__/**/*.tsx'],
    rules: {
      // Galata's helpers are for the browser tests.
      'jupyter/galata-prefer-filebrowser-helper': 'off',
      'jupyter/galata-prefer-menu-helper': 'off',
      'jupyter/galata-prefer-notebook-cell-helper': 'off',
      'jupyter/galata-prefer-sidebar-activity-helper': 'off',
      'jupyter/require-soft-assertions-before-snapshots': 'off'
    }
  },
  {
    files: ['ui-tests/**/*.ts'],
    languageOptions: {
      parserOptions: {
        project: 'ui-tests/tsconfig.json',
        tsconfigRootDir: import.meta.dirname
      }
    },
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "CallExpression[callee.property.name='waitForTimeout']",
          message:
            'Do not wait a fixed time: check with a web-first assertion or expect.poll.'
        }
      ]
    }
  },
  prettierRecommended,
  {
    // After prettier's config, which turns curly off.
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      curly: ['error', 'all']
    }
  }
]);
