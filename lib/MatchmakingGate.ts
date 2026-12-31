// Coordinate pending matchmaking in this runner. A lost connection is not a cancellation.
class MatchmakingGate<T = unknown> {
  limit: number;
  active: Set<T>;
  waiting: T[];

  constructor(limit = 1) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('--max-queued: 1..500');
    this.limit = limit;
    this.active = new Set<T>();
    this.waiting = [];
  }

  acquire(bot: T): boolean {
    if (this.active.has(bot)) return false;
    if (!this.waiting.includes(bot)) this.waiting.push(bot);
    if (this.active.size >= this.limit || this.waiting[0] !== bot) return false;
    this.waiting.shift();
    this.active.add(bot);
    return true;
  }

  occupy(bot: T): void {
    this.waiting = this.waiting.filter((value) => value !== bot);
    this.active.add(bot);
  }

  release(bot: T): void {
    this.active.delete(bot);
    this.waiting = this.waiting.filter((value) => value !== bot);
  }
}

export = MatchmakingGate;
