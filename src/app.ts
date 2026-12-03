import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import {
  completeWithRetry,
  createTurnClient,
  KeikiSignatureError,
  KeikiSigningSecretMissingError,
  KeikiTurnKeysUnavailableError,
  keikiMessagesPrompt,
  verifyKeikiDispatch,
  type KeikiTurn,
} from '@onkeiki/channels'
import { askAgent, type Agent } from './agent.ts'

export function createApp(agent: Agent, options: { agentId: string; signingSecret?: string }) {
  const app = new Hono()
  const running = new Map<string, AbortController>()
  app.get('/', c => c.text('LangGraph.js iMessage starter'))
  app.post('/keiki/turn', bodyLimit({ maxSize: 5 * 1024 * 1024 }), async c => {
    let verified
    try {
      verified = await verifyKeikiDispatch(
        { rawBody: await c.req.text(), headers: c.req.raw.headers },
        { signingSecret: options.signingSecret, turnKeys: {} },
      )
    } catch (error) {
      if (error instanceof KeikiSignatureError) return c.json({ error: error.code }, 401)
      if (error instanceof KeikiSigningSecretMissingError) return c.json({ error: 'signing_secret_missing' }, 401)
      if (error instanceof KeikiTurnKeysUnavailableError) return c.json({ error: 'turn_keys_unavailable' }, 503)
      throw error
    }

    const signedAgent = verified.kind === 'turn' ? verified.turn.agentId
      : verified.kind === 'cancelled' ? verified.cancelled.agentId
      : verified.kind === 'arrival' ? verified.arrival.agentId
      : verified.kind === 'reaction' ? verified.reaction.agentId : undefined
    if (signedAgent !== undefined && signedAgent !== options.agentId) return c.json({ error: 'unknown_agent' }, 401)

    if (verified.kind === 'turn') {
      const { turn, turnToken } = verified
      if (!running.has(turn.turnId)) {
        const controller = new AbortController()
        running.set(turn.turnId, controller)
        void runTurn(agent, turn, turnToken, controller.signal).finally(() => running.delete(turn.turnId))
      }
    } else if (verified.kind === 'cancelled') {
      running.get(verified.cancelled.turnId)?.abort()
    }
    return c.json({ accepted: true }, 202)
  })
  return app
}

async function runTurn(agent: Agent, turn: KeikiTurn, token: string, controller: AbortSignal) {
  const client = createTurnClient({ turnUrl: turn.keiki.turnUrl, turnToken: token })
  const remaining = Date.parse(turn.deadline) - Date.now()
  const signal = AbortSignal.any([controller, AbortSignal.timeout(Number.isFinite(remaining) ? Math.max(0, remaining) : 0)])
  let result: Parameters<typeof completeWithRetry>[1]
  try {
    signal.throwIfAborted()
    if (!Number.isFinite(remaining) || remaining <= 0) throw new Error('turn_deadline_expired')
    if (!turn.silent && turn.messages.length) {
      const text = await askAgent(agent, JSON.stringify([turn.agentId, turn.conversationId]), keikiMessagesPrompt(turn.messages), signal)
      signal.throwIfAborted()
      const reply = await client.message(text, { idempotencyKey: `${turn.turnId}:reply` })
      if (!reply.ok) throw new Error('reply_failed')
    }
    result = { status: 'completed' }
  } catch {
    result = { status: 'failed', error: signal.aborted ? 'cancelled_or_expired' : 'agent_or_delivery_failed' }
  }
  try {
    const completed = await completeWithRetry(client, result)
    if (!completed.ok) console.error(`turn ${turn.turnId}: completion failed (${completed.code})`)
  } catch {
    console.error(`turn ${turn.turnId}: completion unavailable`)
  }
}
