/**
 * Simple per-guild async mutex so concurrent interactions (e.g. double clicks)
 * cannot race when creating or mutating tickets.
 */
export class GuildMutex {
  private readonly chains = new Map<string, Promise<void>>();

  async run<T>(guildId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(guildId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    this.chains.set(guildId, tail);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.chains.get(guildId) === tail) {
        this.chains.delete(guildId);
      }
    }
  }
}
