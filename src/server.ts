import { serve } from '@hono/node-server'
import { createAgent } from './agent.ts'
import { createApp } from './app.ts'

const agentId = process.env.KEIKI_AGENT_ID?.trim()
if (!agentId) throw new Error('Set KEIKI_AGENT_ID to your Keiki agent ID.')
if (!process.env.OPENAI_API_KEY) throw new Error('Set OPENAI_API_KEY for your model provider.')

const app = createApp(createAgent(), { agentId, signingSecret: process.env.KEIKI_SIGNING_SECRET || undefined })
serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 3000) })
