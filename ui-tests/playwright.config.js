const baseConfig = require('@jupyterlab/galata/lib/playwright-config');

// People run their own JupyterLab on 8888, and the tests would use its folders.
const port = process.env.UI_TEST_PORT ?? '8879';
const inNotebook = process.env.UI_TEST_APP === 'notebook';

module.exports = {
  ...baseConfig,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  use: {
    ...baseConfig.use,
    appPath: inNotebook ? '' : '/lab',
    // The trace has a picture of each step, so a video adds no information.
    trace: 'retain-on-first-failure',
    video: 'off',
    baseURL: `http://localhost:${port}`,
    // A Chromium to use instead of the build that Playwright downloads.
    ...(process.env.UI_TEST_CHROMIUM
      ? { launchOptions: { executablePath: process.env.UI_TEST_CHROMIUM } }
      : {})
  },
  webServer: {
    command: `jlpm ${inNotebook ? 'start:notebook' : 'start'} --ServerApp.port=${port}`,
    url: `http://localhost:${port}/api`,
    timeout: 120 * 1000,
    reuseExistingServer: !process.env.CI
  }
};
