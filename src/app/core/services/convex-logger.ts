import { ConvexError } from 'convex/values';

/**
 * Logger type that matches Convex's Logger interface.
 */
export type Logger = {
  logVerbose(...args: any[]): void;
  log(...args: any[]): void;
  warn(...args: any[]): void;
  error(...args: any[]): void;
};

/**
 * Custom logger that filters out UserFacingError / ConvexError messages from the console.
 * These are validation/business logic errors that should only be shown via toast notifications.
 * All other errors (unexpected failures, bugs, etc.) are logged normally.
 */
export class ConvexCustomLogger implements Logger {
  private shouldFilterError(args: any[]): boolean {
    for (const arg of args) {
      if (arg && typeof arg === 'string') {
        if (arg.includes('UserFacingError') || arg.includes('ConvexError')) {
          return true;
        }
      } else if (
        arg instanceof ConvexError ||
        (arg && (arg.name === 'UserFacingError' || arg.name === 'ConvexError'))
      ) {
        return true;
      }
    }
    return false;
  }

  logVerbose(...args: any[]): void {
    console.log(...args);
  }

  log(...args: any[]): void {
    console.log(...args);
  }

  warn(...args: any[]): void {
    console.warn(...args);
  }

  error(...args: any[]): void {
    if (!this.shouldFilterError(args)) {
      console.error(...args);
    }
  }
}
