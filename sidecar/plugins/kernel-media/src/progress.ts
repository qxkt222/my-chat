/**
 * In-process progress hub for `media.image.generate` → `media.imageProgress` mux stream.
 * Pure module (no I/O). Each job's events are kept in a small ring (last 32 jobs, ≤64 events each) so a
 * late subscriber to a finished job still receives the recorded events followed by the terminal event.
 */

export type ImagePhase = 'start' | 'submitting' | 'queued' | 'polling' | 'progress' | 'downloading' | 'saving' | 'done' | 'error'

export interface ImageProgressEvent {
  jobId: string
  provider: string
  phase: ImagePhase
  ts: number
  percent?: number
  step?: number
  totalSteps?: number
  attempt?: number
  images?: number
  message?: string
}

interface JobRecord {
  events: ImageProgressEvent[]
  terminal: boolean
}

export const MAX_RETAINED_JOBS = 32
export const MAX_EVENTS_PER_JOB = 64

export class ImageProgressHub {
  private readonly jobs = new Map<string, JobRecord>()
  private readonly listeners = new Set<{ jobId: string | null; listener: (event: ImageProgressEvent) => void }>()

  /** Record and fan out one progress event; caps the per-job ring and prunes old jobs. */
  publish(event: ImageProgressEvent): void {
    let job = this.jobs.get(event.jobId)
    if (job === undefined) {
      if (this.jobs.size >= MAX_RETAINED_JOBS) {
        const oldest = this.jobs.keys().next().value
        if (oldest !== undefined) this.jobs.delete(oldest)
      }
      job = { events: [], terminal: false }
      this.jobs.set(event.jobId, job)
    } else {
      this.jobs.delete(event.jobId)
      this.jobs.set(event.jobId, job)
    }
    if (job.events.length >= MAX_EVENTS_PER_JOB) job.events.splice(0, job.events.length - MAX_EVENTS_PER_JOB + 1)
    job.events.push(event)
    if (event.phase === 'done' || event.phase === 'error') job.terminal = true
    for (const entry of [...this.listeners]) {
      if (entry.jobId === null || entry.jobId === event.jobId) {
        try {
          entry.listener(event)
        } catch {
          /* listener failures must never break generation */
        }
      }
    }
  }

  /** Recorded events of one job (copy). */
  eventsOf(jobId: string): ImageProgressEvent[] {
    const job = this.jobs.get(jobId)
    return job === undefined ? [] : [...job.events]
  }

  /** Whether the job reached a terminal phase (`done` / `error`). */
  isTerminal(jobId: string): boolean {
    return this.jobs.get(jobId)?.terminal === true
  }

  /**
   * Subscribe to events. With a `jobId`, already-recorded events are replayed to the listener synchronously
   * (so callers queue them), and only events of that job are delivered; `null` receives every job.
   */
  subscribe(jobId: string | null, listener: (event: ImageProgressEvent) => void): () => void {
    if (jobId !== null) {
      for (const event of this.eventsOf(jobId)) listener(event)
    }
    const entry = { jobId, listener }
    this.listeners.add(entry)
    return () => {
      this.listeners.delete(entry)
    }
  }

  /** Number of retained jobs (diagnostics/tests). */
  get size(): number {
    return this.jobs.size
  }
}
