import { MemorySaver } from '@langchain/langgraph'

export class BoundedMemorySaver extends MemorySaver {
  private readonly threads = new Map<string, number>()
  private readonly maxThreads: number

  constructor(maxThreads = 128) {
    super()
    this.maxThreads = maxThreads
  }

  async run<T>(thread: string, invoke: () => Promise<T>): Promise<T> {
    const active = this.threads.get(thread) ?? 0
    let evicted: string | undefined
    if (!this.threads.has(thread) && this.threads.size >= this.maxThreads) {
      evicted = [...this.threads].find(([, count]) => count === 0)?.[0]
      if (evicted === undefined) throw new Error('agent_memory_busy')
      this.threads.delete(evicted)
    }
    this.threads.delete(thread)
    this.threads.set(thread, active + 1)
    try {
      if (evicted !== undefined) await this.deleteThread(evicted)
      return await invoke()
    } finally {
      const remaining = this.threads.get(thread)! - 1
      this.threads.delete(thread)
      this.threads.set(thread, remaining)
      if (!remaining) this.prune(thread)
    }
  }

  private prune(thread: string) {
    const checkpoints = this.storage[thread]?.['']
    if (!checkpoints) return
    const latest = Object.keys(checkpoints).sort().at(-1)
    if (!latest) return
    for (const id of Object.keys(checkpoints)) {
      if (id !== latest) delete checkpoints[id]
    }
    for (const key of Object.keys(this.writes)) {
      const [owner, namespace, id] = JSON.parse(key)
      if (owner === thread && namespace === '' && id !== latest) delete this.writes[key]
    }
  }
}
