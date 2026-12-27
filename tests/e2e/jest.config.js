/** @type {import('jest').Config} */
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  testMatch: ["**/specs/**/*.e2e-spec.ts"],
  transform: {
    "^.+\\.tsx?$": ["ts-jest", { tsconfig: "./tsconfig.json" }],
  },
  globalSetup: "./setup/global-setup.ts",
  globalTeardown: "./setup/global-teardown.ts",
  // Closes the worker's shared MCP client. It has to run in the WORKER, so it
  // cannot live in `globalTeardown` (different process).
  setupFilesAfterEnv: ["./setup/mcp-client-lifecycle.ts"],
  // ONE WORKER, DELIBERATELY: a second GUI connection kicks the browser keeper
  // (close code 4005) and every spec after it runs blind.
  maxWorkers: 1,
  // The stalled-push spec waits for the backend's 30s push timeout.
  testTimeout: 90000,
  verbose: true,
  bail: false,
};
