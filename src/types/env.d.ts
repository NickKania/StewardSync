import type { TestModeBridge } from "../app/core/test-mode/test-mode.types";

declare global {
  interface Window {
    __STEWARDSYNC_TEST_MODE__?: TestModeBridge;
  }
}
