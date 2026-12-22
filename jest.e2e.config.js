// Core user flow tests. The older specs directly under test/e2e target
// endpoints and an app setup that do not exist, so they are not included.
module.exports = {
  rootDir: '.',
  testRegex: 'test/e2e/core/.*\\.e2e-spec\\.ts$',
  moduleFileExtensions: ['js', 'json', 'ts'],
  testEnvironment: 'node',
  testTimeout: 30_000,
  // Type errors elsewhere in src/ must not stop these tests from running.
  transform: {
    '^.+\\.[tj]s$': [
      'ts-jest',
      {
        tsconfig: {
          isolatedModules: true,
          allowJs: true,
          module: 'commonjs',
          target: 'ES2020',
          esModuleInterop: true,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      },
    ],
  },
  // uuid only ships ES modules.
  transformIgnorePatterns: ['/node_modules/(?!uuid/)'],
  moduleNameMapper: { '^src/(.*)$': '<rootDir>/src/$1' },
};
