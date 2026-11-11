import type { CapturedTransaction } from '@luxray/shared';
import type { TransactionStorage } from './transaction-storage.js';

export interface InMemoryStorageOptions {
  /**
   * Maximum number of transactions retained before oldest are evicted.
   * Default: 1000
   */
  maxCapacity?: number;
}

/**
 * High-performance, memory-bounded in-memory transaction storage.
 * Maintains insertion order and enforces strict memory bounds.
 */
export class InMemoryTransactionStorage implements TransactionStorage {
  private readonly transactions = new Map<string, CapturedTransaction>();
  private readonly maxCapacity: number;
  private readonly listeners = new Set<(tx: CapturedTransaction) => void>();

  constructor(options?: InMemoryStorageOptions) {
    this.maxCapacity = Math.max(1, options?.maxCapacity ?? 1000);
  }

  public save(transaction: CapturedTransaction): void {
    // If updating existing, remove first to refresh insertion order
    if (this.transactions.has(transaction.id)) {
      this.transactions.delete(transaction.id);
    } else if (this.transactions.size >= this.maxCapacity) {
      // Evict oldest transaction (first key in iteration)
      const oldestKey = this.transactions.keys().next().value;
      if (oldestKey !== undefined) {
        this.transactions.delete(oldestKey);
      }
    }

    this.transactions.set(transaction.id, transaction);
    this.notifyListeners(transaction);
  }

  public get(id: string): CapturedTransaction | undefined {
    return this.transactions.get(id);
  }

  public getAll(): readonly CapturedTransaction[] {
    return Array.from(this.transactions.values());
  }

  public filter(predicate: (tx: CapturedTransaction) => boolean): CapturedTransaction[] {
    const results: CapturedTransaction[] = [];
    for (const tx of this.transactions.values()) {
      if (predicate(tx)) {
        results.push(tx);
      }
    }
    return results;
  }

  public getByUrl(urlSubstring: string): CapturedTransaction[] {
    return this.filter((tx) => tx.request.url.includes(urlSubstring));
  }

  public clear(): void {
    this.transactions.clear();
  }

  public size(): number {
    return this.transactions.size;
  }

  public onTransaction(listener: (transaction: CapturedTransaction) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners(tx: CapturedTransaction): void {
    for (const listener of this.listeners) {
      try {
        listener(tx);
      } catch (err) {
        console.error('[InMemoryTransactionStorage] Error in transaction listener:', err);
      }
    }
  }
}

