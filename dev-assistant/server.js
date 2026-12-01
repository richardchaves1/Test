'use strict';

const path = require('node:path');
const express = require('express');
const Anthropic = require('@anthropic-ai/sdk').default;

const { SYSTEM_PROMPT, buildProfileNote } = require('./src/systemPrompt');
const { sanitizeAssistantContent, collectSources } = require('./src/content');

const MODEL = process.env.DEVGUIDE_MODEL || 'claude-opus-5-5';
const EFFORT = process.env.DEVGUIDE_EFFORT || 'medium';
const ACCESS_CODE = process.env.DEVGUIDE_ACCESS_CODE || '';
const MAX_CONTINUATIONS = 5; // pause_turn resumes for long server-side research loops
const MAX_MESSAGE_CHARS = 20000;
const MAX_HISTORY_MESSAGES = 400;

const TOOLS = [
  { type: 'web_search_20260209', name: 'web_search', max_uses: 8 },
  { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 8, citations: { enabled: true } },
];

const client = new Anthropic({ maxRetries: 2 });
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));
// Markdown rendering + HTML sanitizing libraries, served locally (no CDN dependency).
app.get('/vendor/marked.min.js', (req, res) => res.sendFile(require.resolve('marked/marked.min.js')));
app.get('/vendor/purify.min.js', (req, res) =>
  res.sendFile(path.join(path.dirname(require.resolve('dompurify')), 'purify.min.js')));

// --- tiny in-memory rate limiter (per IP) to keep a public URL from running up the bill
const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_MAX = Number(process.env.DEVGUIDE_RATE_LIMIT_PER_HOUR || 60);
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 10000) hits.clear();
  return recent.length > RATE_MAX;
}

app.get('/api/config', (req, res) => {
  res.json({ requiresAccessCode: Boolean(ACCESS_CODE) });
});

function validateHistory(history) {
  if (!Array.isArray(history) || history.length > MAX_HISTORY_MESSAGES) return false;
  return history.every(
    (m) => m && (m.role === 'user' || m.role === 'assistant') && (typeof m.content === 'string' || Array.isArray(m.content)),
  );
}

app.post('/api/chat', async (req, res) => {
  if (ACCESS_CODE && req.get('x-access-code') !== ACCESS_CODE) {
    return res.status(401).json({ error: 'Access code required.' });
  }
  if (rateLimited(req.ip)) {
    return res.status(429).json({ error: 'Too many requests this hour. Please try again later.' });
  }

  const { history = [], message, profile } = req.body || {};
  if (typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'Message is required.' });
  }
  if (message.length > MAX_MESSAGE_CHARS) {
    return res.status(400).json({ error: `Message is too long (max ${MAX_MESSAGE_CHARS} characters).` });
  }
  if (!validateHistory(history)) {
    return res.status(400).json({ error: 'Conversation history is malformed. Start a new chat.' });
  }

  const userContent = [];
  const profileNote = buildProfileNote(profile);
  if (profileNote) userContent.push({ type: 'text', text: profileNote });
  userContent.push({ type: 'text', text: message.trim() });
  const userMessage = { role: 'user', content: userContent };

  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  let activeStream = null;
  let clientGone = false;
  res.on('close', () => {
    clientGone = true;
    if (activeStream) activeStream.abort();
  });

  const messages = [...history, userMessage];
  const newAssistantMessages = [];
  const seenSources = new Set();

  try {
    for (let turn = 0; turn <= MAX_CONTINUATIONS && !clientGone; turn++) {
      const stream = client.beta.messages.stream({
        model: MODEL,
        max_tokens: 32000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default', // on a safety-classifier decline, the API re-runs on a fallback model
        thinking: { type: 'adaptive' },
        output_config: { effort: EFFORT },
        cache_control: { type: 'ephemeral' },
        system: SYSTEM_PROMPT,
        tools: TOOLS,
        messages,
      });
      activeStream = stream;

      stream.on('text', (delta) => send('text', { text: delta }));
      stream.on('contentBlock', (block) => {
        if (block.type === 'server_tool_use') {
          if (block.name === 'web_search' && block.input?.query) {
            send('status', { text: `Searching: ${block.input.query}` });
          } else if (block.name === 'web_fetch' && block.input?.url) {
            send('status', { text: `Reading: ${block.input.url}` });
          }
        } else if (block.type === 'fallback') {
          send('status', { text: 'Switched to a fallback model for this answer.' });
        }
        for (const source of collectSources(block)) {
          if (!seenSources.has(source.url)) {
            seenSources.add(source.url);
            send('source', source);
          }
        }
      });

      const final = await stream.finalMessage();
      const assistantMessage = { role: 'assistant', content: sanitizeAssistantContent(final.content) };
      messages.push(assistantMessage);
      newAssistantMessages.push(assistantMessage);

      if (final.stop_reason === 'pause_turn') continue; // server tool loop paused; resume
      if (final.stop_reason === 'refusal') {
        send('notice', { text: 'The assistant declined to answer this request.' });
      } else if (final.stop_reason === 'max_tokens') {
        send('notice', { text: 'The answer hit the length limit. Ask it to continue.' });
      }
      break;
    }

    if (!clientGone) {
      send('done', { appended: [userMessage, ...newAssistantMessages] });
    }
  } catch (err) {
    if (clientGone) return;
    console.error('Chat error:', err);
    send('error', { error: friendlyError(err) });
  } finally {
    res.end();
  }
});

function friendlyError(err) {
  if (err instanceof Anthropic.AuthenticationError) return 'The server is missing a valid ANTHROPIC_API_KEY.';
  if (err instanceof Anthropic.RateLimitError) return 'The AI service is busy right now. Please try again in a minute.';
  if (err instanceof Anthropic.BadRequestError) return `The request was rejected: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return 'Could not reach the AI service. Check the server network.';
  if (err instanceof Anthropic.APIError) return `AI service error (${err.status ?? 'unknown'}). Please try again.`;
  if (err && /api key|apiKey|authToken/i.test(String(err.message))) {
    return 'The server is missing ANTHROPIC_API_KEY. Set it and restart.';
  }
  return 'Something went wrong. Please try again.';
}

const PORT = Number(process.env.PORT || 3100);
app.listen(PORT, () => {
  console.log(`DevGuide running on http://localhost:${PORT} (model ${MODEL}, effort ${EFFORT})`);
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    console.warn('  Warning: ANTHROPIC_API_KEY is not set; chats will fail until it is.');
  }
});
