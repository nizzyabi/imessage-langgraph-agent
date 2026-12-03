import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, sign } from 'node:crypto'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { AIMessage, ToolMessage } from '@langchain/core/messages'
import { buildAgent } from '../src/agent.ts'
import { createApp } from '../src/app.ts'

const token = 'turn-token'
const secret = 'test-secret'
const agentId = 'agent-1'

test('signed turns run the real graph with tools, conversation memory and isolated threads', async () => {
  const requests: { url: string; body: Record<string, unknown> }[] = []
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const keiki = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/keys') {
      res.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test' }] }))
      return
    }
    assert.equal(req.headers.authorization, `Bearer ${token}`)
    const body = JSON.parse((await Array.fromAsync(req)).join(''))
    requests.push({ url: req.url ?? '', body })
    res.end('{"ok":true}')
  })
  await new Promise<void>(resolve => keiki.listen(0, '127.0.0.1', resolve))
  const addr = keiki.address()
  assert(addr && typeof addr !== 'string')
  const base = `http://127.0.0.1:${addr.port}`
  process.env.KEIKI_TURN_KEYS_URL = `${base}/keys`
  try {
    let unblock!: () => void
    const gate = new Promise<void>(resolve => { unblock = resolve })
    let calls = 0
    const graph = buildAgent(async messages => {
      calls++
      const last = messages.at(-1)!
      if (last instanceof ToolMessage) {
        assert.match(last.text, /Team or Enterprise/)
        return new AIMessage('Use Settings → Integrations → GitHub.')
      }
      if (last.text.includes('Connect GitHub')) {
        await gate
        return new AIMessage({ content: '', tool_calls: [{ name: 'lookup_integration', args: { integration: 'github' }, id: 'lookup' }] })
      }
      if (last.text.includes('crash')) throw new Error('model failed')
      return new AIMessage(messages.some(message => message.text.includes('Connect GitHub')) ? 'GitHub needs Team or Enterprise.' : 'Which integration?')
    })
    const app = createApp(graph, { agentId, signingSecret: secret })
    const ed = createApp(graph, { agentId })
    async function send(id: string, text: string, options: { conversation?: string; signature?: 'ed' | 'invalid' | 'swapped'; agent?: string; silent?: boolean } = {}) {
      const raw = JSON.stringify({
        type: 'keiki.turn', version: 1, turnId: id, agentId: options.agent ?? agentId,
        conversationId: options.conversation ?? 'conversation-1', heldBack: false, silent: options.silent ?? false, quietLoop: false,
        channel: { channel: 'imessage' }, messages: [{ messageId: 'm', text }], history: [],
        context: {}, instructions: '', keiki: { apiBase: base, turnUrl: `${base}/turns/${id}`, mcpUrl: `${base}/mcp` },
        deadline: new Date(Date.now() + 60_000).toISOString(),
      }, null, 2)
      const t = Math.floor(Date.now() / 1000)
      const headers = { 'Content-Type': 'application/json', 'Keiki-Turn-Id': id, 'Keiki-Turn-Token': token }
      const request = { method: 'POST', headers, body: raw }
      if (options.signature === 'ed' || options.signature === 'swapped') {
        const signature = sign(null, Buffer.from(`${t}.${token}.${raw}`), privateKey).toString('base64url')
        return ed.request('/keiki/turn', { ...request, headers: { ...headers, 'Keiki-Turn-Token': options.signature === 'swapped' ? 'wrong' : token, 'Keiki-Signature-Ed25519': `t=${t},kid=test,v1=${signature}` } })
      }
      const signature = createHmac('sha256', options.signature === 'invalid' ? 'wrong' : secret).update(`${t}.${raw}`).digest('hex')
      return app.request('/keiki/turn', { ...request, headers: { ...headers, 'Keiki-Signature': `t=${t},v1=${signature}` } })
    }
    async function waitForTurn(id: string) {
      const url = `/turns/${id}/complete`
      for (let count = 0; count < 100; count++) {
        const complete = requests.find(request => request.url === url)
        if (complete) return complete.body
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      assert.fail(`No completion for ${id}`)
    }
    const reply = (id: string) => requests.find(request => request.url === `/turns/${id}/messages`)?.body

    assert.equal((await send('invalid', 'ignored', { signature: 'invalid' })).status, 401)
    assert.equal((await send('swapped', 'ignored', { signature: 'swapped' })).status, 401)
    assert.equal((await send('wrong', 'ignored', { signature: 'ed', agent: 'other-agent' })).status, 401)
    assert.equal(calls, 0)
    assert.equal((await send('first', 'Connect GitHub', { signature: 'ed' })).status, 202)
    assert.equal((await send('first', 'Connect GitHub', { signature: 'ed' })).status, 202)
    assert.equal(requests.length, 0)
    unblock()
    assert.equal((await waitForTurn('first')).status, 'completed')
    assert.equal(calls, 2)
    assert.equal(reply('first')?.idempotencyKey, 'first:reply')
    assert.equal(reply('first')?.text, 'Use Settings → Integrations → GitHub.')
    assert.equal((await send('next', 'What plan?')).status, 202)
    await waitForTurn('next')
    assert.equal(reply('next')?.text, 'GitHub needs Team or Enterprise.')
    assert.equal((await send('isolated', 'What plan?', { conversation: 'different' })).status, 202)
    await waitForTurn('isolated')
    assert.equal(reply('isolated')?.text, 'Which integration?')
    assert.equal((await send('silent', 'ignored', { silent: true })).status, 202)
    assert.equal((await waitForTurn('silent')).status, 'completed')
    assert.equal(reply('silent'), undefined)
    assert.equal((await send('failed', 'crash', { conversation: 'different' })).status, 202)
    assert.equal((await waitForTurn('failed')).status, 'failed')
    assert.equal(reply('failed'), undefined)
  } finally {
    delete process.env.KEIKI_TURN_KEYS_URL
    keiki.close()
  }
})
