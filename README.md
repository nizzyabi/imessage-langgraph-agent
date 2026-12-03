# How do I build an iMessage agent with LangGraph.js?

Run your LangGraph.js agent on your own server and connect it to iMessage through Keiki. Your graph, model, and tools stay on your server; Keiki runs the line, conversation, and team inbox.

This starter helps customers of a fictional software product set up integrations over text. It uses read-only tools to check prerequisites and remembers which integration the customer is setting up.

## Deploy

In Keiki, create an agent with an **external** harness and copy its ID. Set `KEIKI_AGENT_ID` to that ID and set `OPENAI_API_KEY` before starting the server.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/nizzyabi/imessage-langgraph-agent)

Or use Node.js 24:

```sh
git clone https://github.com/nizzyabi/imessage-langgraph-agent.git
cd imessage-langgraph-agent
npm ci
cp .env.example .env
# Set KEIKI_AGENT_ID and OPENAI_API_KEY in .env before starting.
npm run dev
```

1. In [push mode](https://onkeiki.com/docs/external-harness#configure-an-agent), set the dispatch URL to `https://your-app.example.com/keiki/turn`. For local development use a public HTTPS tunnel to port 3000. Keiki’s platform signature is verified by default; if you generate a signing secret, set the same value as `KEIKI_SIGNING_SECRET` on the server.
2. [Attach an iMessage line](https://onkeiki.com/docs/channels#imessage-lines). Text “Help me connect GitHub”, then “What plan do I need?” The follow-up should get GitHub’s plan requirements without restating the product.

For any Docker host, run `docker build -t imessage-langgraph-agent .`, then `docker run --env-file .env -p 3000:3000 imessage-langgraph-agent`. Put an HTTPS reverse proxy or tunnel in front of the container.

## How a text becomes a reply

Keiki sends a signed turn. The server verifies the raw body, checks the agent ID, and acknowledges the turn before the graph finishes. The graph calls the model and its read-only integration tools. The server uses the short-lived turn token to send the reply and close the turn. No Keiki management API key is required at runtime.

## The agent

`src/agent.ts` defines the graph, the setup instructions, and the tools. The LangGraph checkpointer stores messages by Keiki agent and conversation ID, so a follow-up on one thread cannot see another thread’s messages. The starter feeds it only new inbound messages, not a second copy of Keiki’s conversation history. Replace the demo tools with your product’s read-only integration catalog.

## Environment

| Name | Purpose |
| --- | --- |
| `OPENAI_API_KEY` | Your model provider’s API key |
| `OPENAI_MODEL` | Tool-capable model; defaults to `gpt-4.1-mini` |
| `OPENAI_BASE_URL` | Optional OpenAI-compatible API base URL |
| `KEIKI_AGENT_ID` | Required; rejects turns meant for a different agent |
| `KEIKI_SIGNING_SECRET` | Optional; uses HMAC instead of Keiki’s platform signature when set |
| `PORT` | HTTP port, defaults to 3000 |

## Test

```sh
npm test
npm run build
```

The tests use signed Keiki requests and fake model and turn API responses; they do not require credentials.

## Files

- `src/agent.ts`: graph, system prompt, tools, and checkpoint configuration.
- `src/app.ts`: signed webhook, turn execution, and reply delivery.
- `src/server.ts`: environment and process startup.

## FAQ

**Will memory survive a restart?** No. The in-process `MemorySaver` keeps the latest checkpoint per thread and up to 24 recent customer and assistant messages, excluding finished tool calls and results. It retains up to 128 threads and evicts the least recently used idle thread when it needs room. A restart clears all memory.

For production, install `@langchain/langgraph-checkpoint-postgres` and initialize its `PostgresSaver` with your database connection string. Run `setup()` before serving traffic and pass the saver to `createAgent(checkpointer)` in `src/server.ts`. The message window still applies; configure retention for old checkpoints in your database. Use a shared work queue before running multiple replicas or relying on restart-safe processing.

**Does the agent make account changes?** No. It only looks up setup instructions; the customer or their admin approves and connects integrations in the product.

## Links

- [Keiki template](https://onkeiki.com/templates/imessage-langgraph-agent?ref=gh-imessage-langgraph-agent)
- [External harness docs](https://onkeiki.com/docs/external-harness)
- [LangGraph.js docs](https://docs.langchain.com/oss/javascript/langgraph/overview)

## License

[MIT](LICENSE).
