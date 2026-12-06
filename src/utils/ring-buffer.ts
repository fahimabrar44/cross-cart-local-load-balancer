export class RingBuffer<T> {
  private readonly items: Array<T | undefined>;
  private cursor = 0;
  private count = 0;

  constructor(public readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error('RingBuffer capacity must be a positive integer');
    }
    this.items = new Array<T | undefined>(capacity);
  }

  push(item: T): void {
    this.items[this.cursor] = item;
    this.cursor = (this.cursor + 1) % this.capacity;
    this.count = Math.min(this.count + 1, this.capacity);
  }

  get size(): number {
    return this.count;
  }

  /** Returns newest-first without mutating the buffer. */
  list(limit = this.count): T[] {
    const safeLimit = Math.max(0, Math.min(Math.floor(limit), this.count));
    const result: T[] = [];
    for (let offset = 1; offset <= safeLimit; offset += 1) {
      const index = (this.cursor - offset + this.capacity) % this.capacity;
      const item = this.items[index];
      if (item !== undefined) result.push(item);
    }
    return result;
  }

  clear(): void {
    this.items.fill(undefined);
    this.cursor = 0;
    this.count = 0;
  }
}
