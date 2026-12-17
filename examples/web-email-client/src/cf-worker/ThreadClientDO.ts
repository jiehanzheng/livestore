import { DurableObject } from 'cloudflare:workers'

import { type ClientDoWithRpcCallback, createStoreDoPromise } from '@livestore/adapter-cloudflare'
import { nanoid, type Store } from '@livestore/livestore'
import { handleSyncUpdateRpc } from '@livestore/sync-cf/client'

import { schema as threadSchema, threadTables } from '../stores/thread/schema.ts'
import { seedThread } from '../stores/thread/seed.ts'
import type { Env } from './shared.ts'

// Scoped by storeId
export class ThreadClientDO extends DurableObject<Env> implements ClientDoWithRpcCallback {
  private store!: Store<typeof threadSchema>
  private opening?: Promise<void>
  private previousLabels: ReadonlyArray<{
    readonly threadId: string
    readonly labelId: string
    readonly appliedAt: Date
  }> = [] // labels for the single thread in this store
  private threadPublished = false // track if we've published the thread creation event

  async initialize({ threadId, inboxLabelId }: { threadId: string; inboxLabelId: string }) {
    await this.ensureOpen(`thread-${threadId}`, inboxLabelId)
  }

  private async ensureOpen(storeId: string, inboxLabelId?: string) {
    this.opening ??= this.open(storeId, inboxLabelId).catch((error) => {
      this.opening = undefined
      throw error
    })
    await this.opening
  }

  private async open(storeId: string, inboxLabelId?: string) {
    const threadId = storeId.slice('thread-'.length)
    // After eviction, initial sync may already include the change that woke us.
    // Compare against the mailbox projection so removals are visible too.
    if (inboxLabelId === undefined) {
      const projection = await this.env.MAILBOX_CLIENT_DO.getByName('mailbox-root').projection(threadId)
      this.previousLabels = projection.labels
      this.threadPublished = projection.published
    }

    this.store = await createStoreDoPromise<typeof threadSchema, Env>({
      schema: threadSchema,
      storeId,
      clientId: 'thread-client-do',
      sessionId: nanoid(),
      durableObject: {
        ctx: this.ctx,
        env: this.env,
        bindingName: 'THREAD_CLIENT_DO',
      },
      getSyncBackendStub: () => this.env.SYNC_BACKEND_DO.getByName(storeId),
      livePull: true,
    })
    if (inboxLabelId !== undefined && this.store.query(threadTables.thread.count()) === 0) {
      seedThread({ store: this.store, threadId, inboxLabelId })
    }

    // Subscribe to threadLabels table changes to detect label applications/removals
    this.store.subscribe(threadTables.threadLabels, this.publishLabelChanges)

    // Subscribe to thread table changes to detect new threads
    this.store.subscribe(threadTables.thread, this.publishThreadCreated)
  }

  private publishLabelChanges = async (
    currentLabels: ReadonlyArray<{ readonly threadId: string; readonly labelId: string; readonly appliedAt: Date }>,
  ) => {
    try {
      // Find removed labels - publish v1.ThreadLabelRemoved
      for (const { threadId, labelId } of this.previousLabels) {
        if (currentLabels.some((curr) => curr.labelId === labelId) === false) {
          await this.env.CROSS_STORE_EVENTS_QUEUE.send({
            name: 'v1.ThreadLabelRemoved',
            data: {
              threadId,
              labelId,
              removedAt: new Date(),
            },
          })
          console.log(`📤 Published v1.ThreadLabelRemoved: thread=${threadId}, label=${labelId}`)
        }
      }

      // Find added labels - publish v1.ThreadLabelApplied
      for (const { threadId, labelId } of currentLabels) {
        if (this.previousLabels.some((prev) => prev.labelId === labelId) === false) {
          await this.env.CROSS_STORE_EVENTS_QUEUE.send({
            name: 'v1.ThreadLabelApplied',
            data: {
              threadId,
              labelId,
              appliedAt: new Date(),
            },
          })
          console.log(`📤 Published v1.ThreadLabelApplied: thread=${threadId}, label=${labelId}`)
        }
      }

      // Store current state for next comparison
      this.previousLabels = currentLabels
    } catch (error) {
      // Log and continue (per user preference)
      console.error('[ThreadClientDO] Failed to publish label changes:', error)
    }
  }

  private publishThreadCreated = async (
    currentThreads: ReadonlyArray<{
      readonly id: string
      readonly subject: string
      readonly participants: string
      readonly createdAt: Date
    }>,
  ) => {
    try {
      // Since this store manages a single thread, we only publish once
      if (this.threadPublished === true || currentThreads.length === 0) {
        return
      }

      // There should only be one thread in this store, but we'll handle it gracefully
      const thread = currentThreads[0]
      await this.env.CROSS_STORE_EVENTS_QUEUE.send({
        name: 'v1.ThreadCreated',
        data: {
          id: thread.id,
          subject: thread.subject,
          participants: JSON.parse(thread.participants), // Convert back to array
          createdAt: thread.createdAt,
        },
      })
      console.log(`📤 Published v1.ThreadCreated: thread=${thread.id}`)
      this.threadPublished = true
    } catch (error) {
      console.error('[ThreadClientDO] Failed to publish thread created:', error)
    }
  }

  async syncUpdateRpc(payload: Uint8Array<ArrayBuffer>, storeId: string) {
    // A cold open pulls the committed change. Its new RPC stream can reuse the
    // old request number, so forwarding the stale callback would deliver it twice.
    if (this.opening === undefined) return this.ensureOpen(storeId)
    await this.opening
    await handleSyncUpdateRpc(this.ctx, payload)
  }
}
