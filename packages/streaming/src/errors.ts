/** Raised when the broker cannot be reached or refuses the connection. */
export class StreamUnavailableError extends Error {
  public override readonly name = 'StreamUnavailableError';

  constructor(
    message: string,
    public readonly brokers: readonly string[],
    public override readonly cause?: unknown,
  ) {
    super(message);
  }
}

/** Raised when a record is not a valid envelope. Never inferred as meaning. */
export class StreamProtocolError extends Error {
  public override readonly name = 'StreamProtocolError';
}
