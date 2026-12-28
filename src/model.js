// Talks to any server with an OpenAI-style /chat/completions address
// (llama.cpp, Ollama, vLLM), so the model is a setting, not a code change.

export function createModel({ url, name, key, timeoutMs = 20 * 60_000, maxTokens = 16_000, effort = {}, atOnce = 1 }) {
  const usage = { calls: 0, tokensIn: 0, tokensOut: 0 };

  // A home computer answers one question at a time. Waiting here instead of at the server
  // matters because Node gives up on a request that gets no reply for 5 minutes.
  let free = atOnce;
  const queue = [];
  async function takeTurn(work) {
    if (free > 0) free--;
    else await new Promise((resolve) => queue.push(resolve));
    try {
      return await work();
    } finally {
      if (queue.length) queue.shift()();
      else free++;
    }
  }

  const ask = (question) => takeTurn(() => askNow(question));

  async function askNow({ system, user, schema, schemaName, signal }) {
    const body = {
      model: name,
      // Streamed because Node drops a reply that takes over 5 minutes to start.
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: maxTokens,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      // How long to think before answering, per step. Left out if not set.
      ...(effort[schemaName] && { reasoning_effort: effort[schemaName] }),
      response_format: { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } },
    };
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      signal?.throwIfAborted();
      if (attempt) await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      const timeout = AbortSignal.timeout(timeoutMs);
      let res;
      try {
        res = await fetch(`${url.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(key && { authorization: `Bearer ${key}` }) },
          body: JSON.stringify(body),
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        usage.calls++;
        if (!res.ok) {
          const message = `model server answered ${res.status}: ${(await res.text()).slice(0, 300)}`;
          if (res.status < 500 && res.status !== 429) throw Object.assign(new Error(message), { fatal: true });
          throw new Error(message);
        }
        const reply = await readStream(res.body);
        usage.tokensIn += reply.usage?.prompt_tokens ?? 0;
        usage.tokensOut += reply.usage?.completion_tokens ?? 0;
        if (reply.finish === 'length') {
          body.reasoning_effort = 'none';
          throw new Error('the model ran out of room before finishing its answer');
        }
        return parseJson(reply.text);
      } catch (error) {
        if (error.fatal || signal?.aborted) throw error;
        lastError = error;
      }
    }
    throw lastError;
  }

  return { ask, usage, name, atOnce };
}

async function readStream(body) {
  const reply = { text: '', finish: null, usage: null };
  const decoder = new TextDecoder();
  let buffer = '';
  const readLine = (line) => {
    if (!line.startsWith('data:') || line.includes('[DONE]')) return;
    const data = JSON.parse(line.slice(5));
    if (data.error) throw new Error(`model server error: ${data.error.message ?? data.error}`);
    reply.text += data.choices?.[0]?.delta?.content ?? '';
    reply.finish = data.choices?.[0]?.finish_reason ?? reply.finish;
    reply.usage = data.usage ?? reply.usage;
  };
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    lines.forEach(readLine);
  }
  readLine(buffer);
  if (!reply.finish) throw new Error('the model server hung up before finishing');
  return reply;
}

// Models sometimes wrap JSON in thinking text or a code fence.
export function parseJson(text) {
  const clean = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('model did not return JSON');
  return JSON.parse(clean.slice(start, end + 1));
}
