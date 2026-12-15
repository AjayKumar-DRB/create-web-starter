import { defineConfig } from 'vite-plus';

export default defineConfig({
  fmt: {
    singleQuote: true,
    semi: true,
    tabWidth: 2,
    trailingComma: 'es5',
    ignorePatterns: [
      'dist/**',
      'coverage/**',
      'templates/**',
      '**/templates/**',
      '.tmp-matrix/**',
      '**/.npm-publish/**',
      '.agent/**',
      'design-system/**',
    ],
  },
  lint: {
    plugins: ['typescript', 'import', 'unicorn'],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    categories: {
      correctness: 'error',
      suspicious: 'warn',
    },
    rules: {
      'no-console': 'off',
    },
    ignorePatterns: [
      'dist/**',
      'coverage/**',
      'templates/**',
      '**/templates/**',
      '.tmp-matrix/**',
      '**/.npm-publish/**',
      '.agent/**',
    ],
  },
  staged: {
    '*': 'vp check --fix',
  },
  run: {
    enablePrePostScripts: true,
    cache: {
      scripts: true,
      tasks: true,
    },
  },
});
