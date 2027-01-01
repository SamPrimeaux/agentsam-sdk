// The payments package is ESM; tests compile its source directly.
module.exports = {
  testEnvironment: 'node',
  transform: { '^.+\\.(t|j)sx?$': ['ts-jest', { tsconfig: { jsx: 'react-jsx', module: 'commonjs', moduleResolution: 'node10', allowJs: true, esModuleInterop: true, isolatedModules: true }, diagnostics: false }] },
  transformIgnorePatterns: ['/node_modules/(?!@stripe/ui-extension-sdk)'],
  moduleNameMapper: {
    '^@inneranimalmedia/agentsam-payments$': '<rootDir>/../../packages/agentsam-payments/src/index.ts',
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
};
