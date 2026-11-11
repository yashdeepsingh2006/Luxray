import type { CapturedTransaction } from '@luxray/shared';

/**
 * Storage contract for captured network transactions.
 */
export interface TransactionStorage {
  /**
   * Persists or updates a transaction in storage.
   */
  save(transaction: CapturedTransaction): void;

  /**
   * Retrieves a transaction by its unique ID.
   */
  get(id: string): CapturedTransaction | undefined;

  /**
   * Returns all stored transactions in insertion order.
   */
  getAll(): readonly CapturedTransaction[];

  /**
   * Filters stored transactions by a predicate function.
   */
  filter(predicate: (tx: CapturedTransaction) => boolean): CapturedTransaction[];

  /**
   * Finds transactions whose request URL contains the specified substring.
   */
  getByUrl(urlSubstring: string): CapturedTransaction[];

  /**
   * Clears all stored transactions.
   */
  clear(): void;

  /**
   * Returns the count of stored transactions.
   */
  size(): number;

  /**
   * Subscribes to transaction save/update events.
   * Returns an unsubscribe function.
   */
  onTransaction(listener: (transaction: CapturedTransaction) => void): () => void;
}

