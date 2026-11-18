export interface FrontierEntry {
  readonly url: string;
  readonly depth: number;
}

/**
 * Breadth-first frontier with canonical-URL deduplication.
 *
 * BFS rather than DFS keeps page order reproducible and makes "closest pages
 * first" true when a page limit truncates the crawl.
 */
export class Frontier {
  private readonly queue: FrontierEntry[] = [];
  private readonly seen = new Set<string>();

  constructor(
    startUrl: string,
    private readonly maxDepth: number,
  ) {
    this.enqueue(startUrl, 0);
  }

  /** Returns false when the URL was already scheduled or is too deep. */
  public enqueue(url: string, depth: number): boolean {
    if (depth > this.maxDepth) return false;
    if (this.seen.has(url)) return false;
    this.seen.add(url);
    this.queue.push({ url, depth });
    return true;
  }

  public next(): FrontierEntry | null {
    return this.queue.shift() ?? null;
  }

  public has(url: string): boolean {
    return this.seen.has(url);
  }

  public get size(): number {
    return this.queue.length;
  }

  public get scheduled(): number {
    return this.seen.size;
  }
}
