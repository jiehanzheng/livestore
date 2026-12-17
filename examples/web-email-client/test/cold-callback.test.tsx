import { expect, it, vi } from 'vitest'

import { ThreadClientDO } from '../src/cf-worker/ThreadClientDO.ts'
import { MailboxClientDO } from '../src/cf-worker/MailboxClientDO.ts'
import { threadTables } from '../src/stores/thread/schema.ts'

const { open, forward } = vi.hoisted(() => ({ open: vi.fn(), forward: vi.fn() }))
vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(readonly ctx: unknown, readonly env: unknown) {}
  },
}))
vi.mock('@livestore/adapter-cloudflare', () => ({ createStoreDoPromise: open }))
vi.mock('@livestore/sync-cf/client', () => ({ handleSyncUpdateRpc: forward }))

it('reconciles cold removals against the mailbox and only forwards subsequent callbacks', async () => {
  const send = vi.fn()
  const ctx = {}
  const projection = vi.fn().mockResolvedValue({
    published: true,
    labels: [{ threadId: 'one', labelId: 'travel', appliedAt: new Date(0) }],
  })
  const env = {
    MAILBOX_CLIENT_DO: { getByName: () => ({ projection }) },
    CROSS_STORE_EVENTS_QUEUE: { send },
  }
  const thread = new ThreadClientDO(ctx as never, env as never)
  open.mockResolvedValueOnce({
    subscribe(table: unknown, emit: (rows: unknown[]) => void) {
      emit(table === threadTables.threadLabels ? [] : [{ id: 'one' }])
    },
  })
  const payload = new Uint8Array([1])
  await thread.syncUpdateRpc(payload, 'thread-one')
  expect(projection).toHaveBeenCalledWith('one')
  expect(send).toHaveBeenCalledExactlyOnceWith({
    name: 'v1.ThreadLabelRemoved',
    data: { threadId: 'one', labelId: 'travel', removedAt: expect.any(Date) },
  })
  expect(forward).not.toHaveBeenCalled()
  await thread.syncUpdateRpc(payload, 'thread-one')
  expect(forward).toHaveBeenCalledExactlyOnceWith(ctx, payload)
})

it('shares one mailbox open and ignores redelivery of a projected label', async () => {
  const commit = vi.fn()
  const query = vi.fn().mockReturnValueOnce(1).mockReturnValueOnce([]).mockReturnValue([{ labelId: 'travel' }])
  open.mockClear().mockResolvedValueOnce({ query, commit })
  const mailbox = new MailboxClientDO({} as never, {} as never)
  const label = { threadId: 'one', labelId: 'travel', appliedAt: new Date(0) }
  await Promise.all([mailbox.applyThreadLabel(label), mailbox.applyThreadLabel(label)])
  expect(open).toHaveBeenCalledTimes(1)
  expect(commit).toHaveBeenCalledTimes(1)
})
