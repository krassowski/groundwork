const jestJupyterLab = require('@jupyterlab/testutils/lib/jest-config');

const baseConfig = jestJupyterLab(__dirname);

module.exports = {
  ...baseConfig,
  automock: false,
  collectCoverageFrom: [
    'src/**/*.{ts,tsx}',
    '!src/**/*.d.ts',
    '!src/**/.ipynb_checkpoints/*'
  ],
  coverageReporters: ['lcov', 'text'],
  setupFiles: [
    ...(baseConfig.setupFiles ?? []),
    '<rootDir>/src/__tests__/browserMethods.ts',
    '<rootDir>/src/__tests__/throwIfAborted.ts'
  ],
  modulePathIgnorePatterns: ['<rootDir>/whybook_groundwork/labextension'],
  transform: {
    ...baseConfig.transform,
    '\\.py$': '@jupyterlab/testing/lib/jest-raw-loader.js'
  },
  testRegex: 'src/.*/.*.spec.ts[x]?$'
};
