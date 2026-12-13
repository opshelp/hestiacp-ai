// OpenAI-compatible streaming Chat Completions client (OpenRouter, OpenAI, Gemini, Ollama, etc.).
// Zero third-party dependencies; supports tool calling, first-byte/idle timeouts, and fallback model retry.

const FIRST_BYTE_TIMEOUT_MS = 60_000;
const STREAM_IDLE_TIMEOUT_MS = 120_000;
const TEST_TIMEOUT_MS = 20_000;

function buildHeaders(llm) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json',
  };
  if (llm.apiKey) {
    headers.Authorization = `Bearer ${llm.apiKey}`;
  }
  if (String(llm.baseUrl || '').includes('openrouter.ai')) {
    headers['X-Title'] = 'HestiaCP AI';
  }
  return headers;
}

async function streamOnce({ baseUrl, apiKey, model, messages, tools, onDelta, signal }) {
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const abortController = new AbortController();
  const combinedSignal = signal ? AbortSignal.any([signal, abortController.signal]) : abortController.signal;

  let firstByteTimer = setTimeout(
    () => abortController.abort(new Error('LLM request timed out waiting for first response (60s).')),
    FIRST_BYTE_TIMEOUT_MS,
  );
  let idleTimer = null;

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(
      () => abortController.abort(new Error('LLM stream stalled with no data for 120s.')),
      STREAM_IDLE_TIMEOUT_MS,
    );
  };

  let emittedAny = false;
  try {
    const body = {
      model,
      messages,
      stream: true,
      ...(tools && tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: buildHeaders({ baseUrl, apiKey }),
      body: JSON.stringify(body),
      signal: combinedSignal,
    });

    clearTimeout(firstByteTimer);
    firstByteTimer = null;

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let errMsg = `LLM provider returned HTTP ${res.status}`;
      try {
        const parsed = JSON.parse(errText);
        const detail = parsed?.error?.message || parsed?.message || parsed?.error;
        if (detail) errMsg += `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
      } catch {
        if (errText.trim()) errMsg += `: ${errText.trim().slice(0, 280)}`;
      }
      const err = new Error(errMsg);
      err.status = res.status;
      err.retryable = res.status === 429 || res.status >= 500 || res.status === 404;
      throw err;
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();

    if (!contentType.includes('text/event-stream')) {
      const json = await res.json();
      const msg = json?.choices?.[0]?.message || {};
      const content = typeof msg.content === 'string' ? msg.content : '';
      if (content) {
        emittedAny = true;
        onDelta?.(content);
      }
      const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      return {
        model,
        content,
        toolCalls,
        finishReason: json?.choices?.[0]?.finish_reason || 'stop',
      };
    }

    if (!res.body) {
      throw new Error('LLM provider returned an empty stream body.');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let finishReason = 'stop';
    const toolCallsByIndex = new Map();

    const processSseLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line || line.startsWith(':') || !line.startsWith('data:')) return;
      const dataStr = line.slice(5).trim();
      if (dataStr === '[DONE]') return;

      let chunk;
      try {
        chunk = JSON.parse(dataStr);
      } catch {
        return;
      }

      if (chunk.error) {
        const detail = chunk.error.message || JSON.stringify(chunk.error);
        throw new Error(`LLM stream error: ${detail}`);
      }

      const choice = chunk.choices?.[0];
      if (!choice) return;
      if (choice.finish_reason) {
        finishReason = choice.finish_reason;
      }

      const delta = choice.delta || {};
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        emittedAny = true;
        content += delta.content;
        onDelta?.(delta.content);
      }

      if (Array.isArray(delta.tool_calls)) {
        emittedAny = true;
        for (const tc of delta.tool_calls) {
          const idx = typeof tc.index === 'number' ? tc.index : 0;
          let entry = toolCallsByIndex.get(idx);
          if (!entry) {
            entry = {
              id: tc.id || `call_${idx}_${Date.now()}`,
              type: 'function',
              function: { name: '', arguments: '' },
            };
            toolCallsByIndex.set(idx, entry);
          }
          if (tc.id) entry.id = tc.id;
          if (tc.function?.name) entry.function.name += tc.function.name;
          if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
        }
      }
    };

    resetIdleTimer();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        resetIdleTimer();
        buffer += decoder.decode(value, { stream: true });

        let nlIdx;
        while ((nlIdx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nlIdx);
          buffer = buffer.slice(nlIdx + 1);
          processSseLine(line);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        processSseLine(buffer);
      }
    } finally {
      reader.releaseLock();
    }

    const toolCalls = [...toolCallsByIndex.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v)
      .filter((v) => v.function.name);

    return { model, content, toolCalls, finishReason };
  } catch (err) {
    err.emittedAny = emittedAny;
    throw err;
  } finally {
    if (firstByteTimer) clearTimeout(firstByteTimer);
    if (idleTimer) clearTimeout(idleTimer);
  }
}

export async function streamChatCompletion({ llm, messages, tools, onDelta, signal }) {
  try {
    return await streamOnce({
      baseUrl: llm.baseUrl,
      apiKey: llm.apiKey,
      model: llm.model,
      messages,
      tools,
      onDelta,
      signal,
    });
  } catch (err) {
    if (
      llm.fallbackModel &&
      llm.fallbackModel !== llm.model &&
      !err.emittedAny &&
      !signal?.aborted
    ) {
      return await streamOnce({
        baseUrl: llm.baseUrl,
        apiKey: llm.apiKey,
        model: llm.fallbackModel,
        messages,
        tools,
        onDelta,
        signal,
      });
    }
    throw err;
  }
}

export async function testLlmConnection(llm) {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Connection timed out (20s).')), TEST_TIMEOUT_MS);
  try {
    const url = `${llm.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const res = await fetch(url, {
      method: 'POST',
      headers: buildHeaders(llm),
      body: JSON.stringify({
        model: llm.model,
        messages: [{ role: 'user', content: 'Reply with OK.' }],
        max_tokens: 32,
        stream: false,
      }),
      signal: controller.signal,
    });
    const latencyMs = Date.now() - start;
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      let detail = text.slice(0, 240);
      try {
        const parsed = JSON.parse(text);
        detail = parsed?.error?.message || parsed?.message || detail;
      } catch {
        // keep text slice
      }
      return {
        ok: false,
        status: res.status,
        latencyMs,
        model: llm.model,
        error: `HTTP ${res.status}: ${detail}`,
      };
    }
    let reply = '';
    try {
      const parsed = JSON.parse(text);
      reply = String(parsed?.choices?.[0]?.message?.content || '').trim().slice(0, 80);
    } catch {
      reply = 'OK';
    }
    return { ok: true, status: res.status, latencyMs, model: llm.model, reply };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      model: llm.model,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}
