// What a command can fail with, and the exit code each one means:
// 1 a tool or server error, 2 a usage mistake, 3 not signed in.
export class CliError extends Error {
  constructor(message: string, readonly exit: 1 | 2 | 3 = 1) {
    super(message);
  }
}

export class UsageError extends CliError {
  constructor(message: string) {
    super(`${message} Run buildtrack help for usage.`, 2);
  }
}

export class NotSignedIn extends CliError {
  constructor(why = 'Not signed in to BuildTrack.') {
    super(`${why} Sign in with: buildtrack login --url <your BuildTrack address>`, 3);
  }
}
