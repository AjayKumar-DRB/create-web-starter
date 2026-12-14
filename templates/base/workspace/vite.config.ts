import { defineConfig } from 'vite-plus';

export default defineConfig({
  fmt: {
    singleQuote: true,
    semi: true,
    tabWidth: 2,
    trailingComma: 'es5',
    ignorePatterns: ['.next/**', 'dist/**', 'generated/**', 'coverage/**', '**/next-env.d.ts'],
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
      'no-underscore-dangle': ['warn', { allow: ['_id'] }],
    },
    settings: {
      react: { version: '19.3' },
      next: { rootDir: 'apps/web' },
    },
    overrides: [
      {
        files: ['apps/web/**'],
        plugins: ['react', 'nextjs', 'jsx-a11y'],
        rules: {
          'react/react-in-jsx-scope': 'off',
        },
      },
    ],
    ignorePatterns: ['.next/**', 'dist/**', 'generated/**', '**/next-env.d.ts'],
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
