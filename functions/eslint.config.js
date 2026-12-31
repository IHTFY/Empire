const js = require('@eslint/js');
const { defineConfig } = require('eslint/config');
// @ts-expect-error -- eslint-plugin-promise ships no type declarations
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- eslint-plugin-promise ships no type declarations
const promise = /** @type {import('eslint').ESLint.Plugin} */ (require('eslint-plugin-promise'));
const { configs: sonarjsConfigs } = require('eslint-plugin-sonarjs');
const globals = require('globals');
const tseslint = require('typescript-eslint');

module.exports = defineConfig(
  { ignores: ['node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  sonarjsConfigs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: globals.node,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: __dirname
      }
    },
    plugins: {
      promise
    },
    rules: {
      // CommonJS package loads modules with require().
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/ban-ts-comment': ['error', { minimumDescriptionLength: 10 }],
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { allowDefaultCaseForExhaustiveSwitch: false, requireDefaultForNonUnion: true }
      ],
      '@typescript-eslint/consistent-type-assertions': [
        'error',
        { assertionStyle: 'as', objectLiteralTypeAssertions: 'never' }
      ],
      complexity: ['error', 6],
      'max-depth': ['error', 2],
      'no-nested-ternary': 'error',
      'sonarjs/cognitive-complexity': ['error', 6],

      // Existing functions rules preserved below.
      'no-template-curly-in-string': 1,
      'consistent-return': 1,
      'array-callback-return': 1,
      eqeqeq: 2,
      'no-alert': 2,
      'no-caller': 2,
      'no-eq-null': 2,
      'no-eval': 2,
      'no-extend-native': 1,
      'no-extra-bind': 1,
      'no-extra-label': 1,
      'no-implicit-coercion': 1,
      'no-loop-func': 1,
      'no-new-func': 2,
      'no-new-wrappers': 1,
      'no-throw-literal': 2,
      'prefer-promise-reject-errors': 2,
      'for-direction': 2,
      'getter-return': 2,
      'no-await-in-loop': 2,
      'no-compare-neg-zero': 2,
      'no-shadow-restricted-names': 2,
      'prefer-arrow-callback': 1,
      'promise/always-return': 2,
      'promise/catch-or-return': 2,
      'promise/no-nesting': 1
    }
  },
  {
    // Tests read fixtures they just built, and node:test's test() registers promises with the runner.
    files: ['test/**/*.test.cjs'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-floating-promises': [
        'error',
        { allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: 'test' }] }
      ]
    }
  },
  {
    // Intentionally evaluates modules in isolated node:vm contexts with fake Firebase services.
    files: ['test/emulators.test.cjs', 'test/support/functions.cjs'],
    rules: {
      'sonarjs/code-eval': 'off'
    }
  },
  // Existing JS files with checkJs type errors, tracked in #266.
  {
    files: [
      'reveal-state.js',
      'reveal.js',
      'room-lifecycle.js',
      'test/bot-rereads.test.cjs',
      'test/emulators.test.cjs',
      'test/presence.test.cjs',
      'test/room-state.test.cjs',
      'test/rounds.test.cjs',
      'test/rules.test.cjs',
      'test/support/functions.cjs',
      'test/voice-limits.test.cjs',
      'voice.js'
    ],
    rules: {
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-nocheck': 'allow-with-description', minimumDescriptionLength: 10 }
      ]
    }
  },
  // Existing ESLint violators listed by file with only the rules each file breaks, tracked in #266.
  {
    files: ['firebase.js'],
    rules: {
      '@typescript-eslint/restrict-template-expressions': 'off'
    }
  },
  {
    files: ['reveal-state.js'],
    rules: {
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/require-await': 'off'
    }
  },
  {
    files: ['reveal.js'],
    rules: {
      '@typescript-eslint/no-unnecessary-condition': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/only-throw-error': 'off',
      '@typescript-eslint/restrict-plus-operands': 'off',
      '@typescript-eslint/restrict-template-expressions': 'off',
      complexity: 'off',
      'sonarjs/cognitive-complexity': 'off',
      'sonarjs/no-invariant-returns': 'off',
      'sonarjs/pseudo-random': 'off'
    }
  },
  {
    files: ['room-lifecycle.js'],
    rules: {
      '@typescript-eslint/no-dynamic-delete': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/restrict-template-expressions': 'off',
      complexity: 'off',
      'sonarjs/no-alphabetical-sort': 'off',
      'sonarjs/no-invariant-returns': 'off'
    }
  },
  {
    files: ['test/bot-rereads.test.cjs'],
    rules: {
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/require-await': 'off'
    }
  },
  {
    files: ['test/emulators.test.cjs'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off'
    }
  },
  {
    files: ['test/presence.test.cjs'],
    rules: {
      '@typescript-eslint/no-confusing-void-expression': 'off',
      '@typescript-eslint/no-dynamic-delete': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off'
    }
  },
  {
    files: ['test/room-state.test.cjs'],
    rules: {
      '@typescript-eslint/no-dynamic-delete': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/restrict-plus-operands': 'off',
      '@typescript-eslint/restrict-template-expressions': 'off',
      'sonarjs/no-alphabetical-sort': 'off',
      'sonarjs/no-invariant-returns': 'off'
    }
  },
  {
    files: ['test/rounds.test.cjs'],
    rules: {
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/restrict-template-expressions': 'off',
      'sonarjs/no-alphabetical-sort': 'off'
    }
  },
  {
    files: ['test/rules.test.cjs'],
    rules: {
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/restrict-plus-operands': 'off',
      '@typescript-eslint/restrict-template-expressions': 'off',
      'sonarjs/no-alphabetical-sort': 'off',
      'sonarjs/no-identical-functions': 'off',
      'sonarjs/no-nested-assignment': 'off',
      'sonarjs/super-linear-regex': 'off'
    }
  },
  {
    files: ['test/support/functions.cjs'],
    rules: {
      '@typescript-eslint/no-confusing-void-expression': 'off',
      '@typescript-eslint/no-dynamic-delete': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/restrict-plus-operands': 'off',
      '@typescript-eslint/restrict-template-expressions': 'off'
    }
  },
  {
    files: ['test/voice-limits.test.cjs'],
    rules: {
      '@typescript-eslint/await-thenable': 'off',
      '@typescript-eslint/no-implied-eval': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/restrict-plus-operands': 'off',
      '@typescript-eslint/restrict-template-expressions': 'off',
      'sonarjs/no-trivial-assertions': 'off'
    }
  },
  {
    files: ['voice.js'],
    rules: {
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/restrict-plus-operands': 'off',
      '@typescript-eslint/restrict-template-expressions': 'off',
      complexity: 'off',
      'sonarjs/cognitive-complexity': 'off',
      'sonarjs/no-invariant-returns': 'off'
    }
  }
);
