import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AIMessage, ToolMessage } from '@langchain/core/messages'
import { askAgent, buildAgent } from '../src/agent.ts'
import { BoundedMemorySaver } from '../src/memory.ts'

test('memory keeps one checkpoint per thread and a window of complete exchanges', async () => {
  const memory = new BoundedMemorySaver(2)
  const graph = buildAgent(async messages => {
    assert.equal(messages[1]?.type, 'human')
    if (messages.at(-1) instanceof ToolMessage) return new AIMessage('ok')
    assert(messages.length <= 24)
    assert(!messages.some(message => message.type === 'tool'))
    return new AIMessage({ content: '', tool_calls: [{ name: 'list_integrations', args: {}, id: 'lookup' }] })
  }, memory)
  const signal = new AbortController().signal
  const history = (scope: string) => Array.fromAsync(memory.list({ configurable: { thread_id: scope } }))

  await askAgent(graph, 'old', 'old thread', signal)
  await askAgent(graph, 'recent', 'recent thread', signal)
  for (let i = 0; i < 15; i++) await askAgent(graph, 'old', `question ${i}`, signal)
  const saved = await history('old')
  assert.equal(saved.length, 1)
  const messages = saved[0].checkpoint.channel_values.messages as AIMessage[]
  assert.equal(messages.length, 24)
  assert.equal(messages[0].text, 'question 3')
  assert.equal(messages.at(-1)?.text, 'ok')
  assert(Object.keys(memory.writes).length <= 2)

  await askAgent(graph, 'new', 'new thread', signal)
  assert.equal((await history('recent')).length, 0)
  assert.equal((await history('old')).length, 1)
  assert.equal((await history('new')).length, 1)
})

test('memory never evicts a thread with an in-flight turn', async () => {
  const memory = new BoundedMemorySaver(2)
  const signal = new AbortController().signal
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const graph = buildAgent(async messages => {
    if (messages.at(-1)?.text === 'wait') {
      started.resolve()
      await finish.promise
    }
    return new AIMessage('ok')
  }, memory)

  const inFlight = askAgent(graph, 'active', 'wait', signal)
  try {
    await started.promise
    await askAgent(graph, 'idle', 'remember me', signal)
    await askAgent(graph, 'new', 'new thread', signal)
    assert(await memory.getTuple({ configurable: { thread_id: 'active' } }))
    assert.equal(await memory.getTuple({ configurable: { thread_id: 'idle' } }), undefined)
  } finally {
    finish.resolve()
    await inFlight
  }
})
