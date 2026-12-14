import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useSSE } from './useSSE';

/** Builds a fake fetch Response whose body streams the given SSE text chunks. */
function streamResponse(chunks: string[], ok = true) {
  const encoder = new TextEncoder();
  let i = 0;
  return {
    ok,
    status: ok ? 200 : 500,
    json: () => Promise.resolve({ error: 'boom' }),
    body: {
      getReader() {
        return {
          read() {
            if (i < chunks.length) {
              return Promise.resolve({ done: false, value: encoder.encode(chunks[i++]) });
            }
            return Promise.resolve({ done: true, value: undefined });
          },
          releaseLock() {},
        };
      },
    },
  };
}

function makeHandlers() {
  return {
    onMessage: vi.fn(),
    onFinish: vi.fn(),
    onError: vi.fn(),
    onMultiStatus: vi.fn(),
    onCouncilEvent: vi.fn(),
  };
}

describe('useSSE', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('streams tokens and finishes with the final payload', async () => {
    const handlers = makeHandlers();
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          streamResponse([
            'data: {"token":"Hello","provider":"openai","model":"gpt-4o"}\n\n',
            'data: {"token":" world"}\n\n',
            'data: {"isFinished":true,"conversationId":"c1"}\n\n',
          ])
        )
      )
    );

    const { result } = renderHook(() => useSSE(handlers));
    act(() => {
      result.current.startStream('tok', [{ role: 'user', content: 'hi' }]);
    });

    await waitFor(() => expect(handlers.onFinish).toHaveBeenCalled());
    expect(handlers.onMessage).toHaveBeenCalledTimes(2);
    expect(handlers.onMessage).toHaveBeenNthCalledWith(1, 'Hello', {
      provider: 'openai',
      model: 'gpt-4o',
    });
    expect(handlers.onFinish).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'c1' })
    );
    expect(handlers.onError).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.streaming).toBe(false));
  });

  it('calls onError when the response is not ok', async () => {
    const handlers = makeHandlers();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(streamResponse([], false)))
    );

    const { result } = renderHook(() => useSSE(handlers));
    act(() => {
      result.current.startStream('tok', [{ role: 'user', content: 'hi' }]);
    });

    await waitFor(() => expect(handlers.onError).toHaveBeenCalled());
    expect(handlers.onFinish).not.toHaveBeenCalled();
  });

  it('routes to /api/chat/multi and reports the plan in Council mode', async () => {
    const handlers = makeHandlers();
    const fetchSpy = vi.fn(() =>
      Promise.resolve(
        streamResponse([
          'data: {"multiStatus":"started","plan":["a","b"]}\n\n',
          'data: {"token":"done"}\n\n',
          'data: {"isFinished":true,"conversationId":"c2"}\n\n',
        ])
      )
    );
    vi.stubGlobal('fetch', fetchSpy);

    const { result } = renderHook(() => useSSE(handlers));
    act(() => {
      result.current.startStream('tok', [{ role: 'user', content: 'hi' }], { multiMode: true });
    });

    await waitFor(() => expect(handlers.onFinish).toHaveBeenCalled());
    expect(fetchSpy).toHaveBeenCalledWith('/api/chat/multi', expect.anything());
    expect(handlers.onMultiStatus).toHaveBeenCalledWith({ type: 'plan', plan: ['a', 'b'] });
  });

  it('routes to /api/chat/mixin when Mixin mode is active', async () => {
    const handlers = makeHandlers();
    const fetchSpy = vi.fn(() =>
      Promise.resolve(
        streamResponse([
          'data: {"token":"mixed"}\n\n',
          'data: {"isFinished":true,"conversationId":"mixin-1"}\n\n',
        ])
      )
    );
    vi.stubGlobal('fetch', fetchSpy);

    const { result } = renderHook(() => useSSE(handlers));
    act(() => {
      result.current.startStream('tok', [{ role: 'user', content: 'hi' }], { mixinMode: true });
    });

    await waitFor(() => expect(handlers.onFinish).toHaveBeenCalled());
    expect(fetchSpy).toHaveBeenCalledWith('/api/chat/mixin', expect.anything());
  });

  it('surfaces SSE error events instead of swallowing them', async () => {
    const handlers = makeHandlers();
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          streamResponse([
            'data: {"error":"Stored credentials for provider \\"openai\\" can no longer be decrypted. Reconnect this provider in Settings."}\n\n',
          ])
        )
      )
    );

    const { result } = renderHook(() => useSSE(handlers));
    act(() => {
      result.current.startStream('tok', [{ role: 'user', content: 'hi' }]);
    });

    await waitFor(() => expect(handlers.onError).toHaveBeenCalled());
    expect(handlers.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'Stored credentials for provider "openai" can no longer be decrypted. Reconnect this provider in Settings.',
      })
    );
    expect(handlers.onFinish).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.streaming).toBe(false));
  });

  it('forwards real council events including proposal progress', async () => {
    const handlers = makeHandlers();
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          streamResponse([
            'data: {"type":"council.start","members":[{"modelId":"gpt-5","provider":"openai","displayName":"gpt-5","color":"#5cb08b"}],"plannedRounds":3}\n\n',
            'data: {"type":"voice.proposal","modelId":"gpt-5","round":1,"approachLabel":"Propuesta real","status":"complete"}\n\n',
            'data: {"type":"council.answer.delta","textDelta":"Hola"}\n\n',
            'data: {"type":"council.answer.done"}\n\n',
            'data: {"isFinished":true,"conversationId":"c3"}\n\n',
          ])
        )
      )
    );

    const { result } = renderHook(() => useSSE(handlers));
    act(() => {
      result.current.startStream('tok', [{ role: 'user', content: 'hi' }], { multiMode: true });
    });

    await waitFor(() => expect(handlers.onFinish).toHaveBeenCalled());
    expect(handlers.onCouncilEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'council.start' })
    );
    expect(handlers.onCouncilEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'voice.proposal' })
    );
    expect(handlers.onMessage).toHaveBeenCalledWith('Hola', {
      provider: 'council',
      model: 'council',
    });
  });

  it('resumeStream re-attaches to a background generation and replays it (P.1)', async () => {
    const handlers = makeHandlers();
    const fetchSpy = vi.fn(() =>
      Promise.resolve(
        streamResponse([
          'data: {"type":"conversation.created","conversationId":"c1"}\n\n',
          'data: {"token":"Resumed answer"}\n\n',
          'data: {"isFinished":true,"conversationId":"c1"}\n\n',
        ])
      )
    );
    vi.stubGlobal('fetch', fetchSpy);

    const { result } = renderHook(() => useSSE(handlers));
    act(() => {
      result.current.resumeStream('c1');
    });

    await waitFor(() => expect(handlers.onFinish).toHaveBeenCalled());
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/chat/stream/c1/live',
      expect.objectContaining({ method: 'GET' })
    );
    expect(handlers.onMessage).toHaveBeenCalledWith('Resumed answer', expect.anything());
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  it('resumeStream exits quietly when no stream is active (stream.inactive)', async () => {
    const handlers = { ...makeHandlers(), onInactive: vi.fn() };
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(streamResponse(['data: {"type":"stream.inactive"}\n\n'])))
    );

    const { result } = renderHook(() => useSSE(handlers));
    act(() => {
      result.current.resumeStream('c1');
    });

    await waitFor(() => expect(result.current.streaming).toBe(false));
    expect(handlers.onError).not.toHaveBeenCalled();
    expect(handlers.onFinish).not.toHaveBeenCalled();
    expect(handlers.onMessage).not.toHaveBeenCalled();
    // The page restores the persisted turn it dropped for the replay.
    expect(handlers.onInactive).toHaveBeenCalledTimes(1);
  });

  it('routes model.selected, tool.preparing and tool.call ids (and never to the message stream)', async () => {
    const handlers = {
      ...makeHandlers(),
      onModelSelected: vi.fn(),
      onToolPreparing: vi.fn(),
      onToolCall: vi.fn(),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          streamResponse([
            'data: {"type":"model.selected","provider":"deepseek","model":"deepseek-reasoner"}\n\n',
            'data: {"type":"tool.preparing","toolCallId":"c1","name":"create_file"}\n\n',
            'data: {"type":"tool.preparing","toolCallId":"c1","name":"create_file","filename":"e.pdf","format":"pdf"}\n\n',
            'data: {"type":"tool.call","toolCallId":"c1","name":"create_file","args":{"filename":"e.pdf"}}\n\n',
            'data: {"type":"some.future.event","x":1}\n\n',
            'data: {"isFinished":true}\n\n',
          ])
        )
      )
    );

    const { result } = renderHook(() => useSSE(handlers));
    act(() => {
      result.current.startStream('tok', [{ role: 'user', content: 'hi' }]);
    });

    await waitFor(() => expect(handlers.onFinish).toHaveBeenCalled());
    expect(handlers.onModelSelected).toHaveBeenCalledWith({
      provider: 'deepseek',
      model: 'deepseek-reasoner',
    });
    expect(handlers.onToolPreparing.mock.calls.map((c) => c[0])).toEqual([
      { toolCallId: 'c1', name: 'create_file' },
      { toolCallId: 'c1', name: 'create_file', filename: 'e.pdf', format: 'pdf' },
    ]);
    expect(handlers.onToolCall).toHaveBeenCalledWith({
      id: 'c1',
      name: 'create_file',
      args: { filename: 'e.pdf' },
    });
    // Unknown events are ignored.
    expect(handlers.onMessage).not.toHaveBeenCalled();
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  it('forwards the Auto routing reason and the persisted message id of model.selected', async () => {
    const handlers = { ...makeHandlers(), onModelSelected: vi.fn() };
    const reason = {
      key: 'auto.documents.best-value',
      summary: {
        es: 'Documentos y archivos → Claude Haiku 5.5',
        en: 'Documents and files → Claude Haiku 5.5',
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          streamResponse([
            `data: ${JSON.stringify({ type: 'model.selected', provider: 'anthropic', model: 'claude-haiku-5-5', reason, messageId: 'm-1' })}\n\n`,
            'data: {"isFinished":true}\n\n',
          ])
        )
      )
    );

    const { result } = renderHook(() => useSSE(handlers));
    act(() => {
      result.current.startStream('tok', [{ role: 'user', content: 'hi' }]);
    });

    await waitFor(() => expect(handlers.onFinish).toHaveBeenCalled());
    expect(handlers.onModelSelected).toHaveBeenCalledWith({
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      reason,
      messageId: 'm-1',
    });
  });

  it('routes tool.event to onToolEvent (and not to the message stream)', async () => {
    const handlers = { ...makeHandlers(), onToolEvent: vi.fn() };
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          streamResponse([
            'data: {"type":"tool.event","tool":"web_search","name":"progress","data":{"n":1}}\n\n',
            'data: {"isFinished":true}\n\n',
          ])
        )
      )
    );

    const { result } = renderHook(() => useSSE(handlers));
    act(() => {
      result.current.startStream('tok', [{ role: 'user', content: 'hi' }]);
    });

    await waitFor(() => expect(handlers.onFinish).toHaveBeenCalled());
    expect(handlers.onToolEvent).toHaveBeenCalledWith({
      tool: 'web_search',
      name: 'progress',
      data: { n: 1 },
    });
    expect(handlers.onMessage).not.toHaveBeenCalled();
  });

  describe('one source of truth for "streaming" (Stop, spinners, rings)', () => {
    function hangingResponse() {
      return {
        ok: true,
        status: 200,
        json: () => Promise.resolve({}),
        body: {
          getReader() {
            return {
              read: () => new Promise<{ done: boolean; value?: Uint8Array }>(() => {}),
              releaseLock() {},
            };
          },
        },
      };
    }

    it('settles on completion (isFinished) and on [DONE]', async () => {
      for (const end of ['data: {"isFinished":true}\n\n', 'data: [DONE]\n\n']) {
        const handlers = makeHandlers();
        vi.stubGlobal(
          'fetch',
          vi.fn(() => Promise.resolve(streamResponse(['data: {"token":"a"}\n\n', end])))
        );
        const { result } = renderHook(() => useSSE(handlers));
        act(() => result.current.startStream('t', [{ role: 'user', content: 'x' }]));
        expect(result.current.streaming).toBe(true);
        await waitFor(() => expect(result.current.streaming).toBe(false));
      }
    });

    it('settles on error and on stop (abort)', async () => {
      const handlers = makeHandlers();
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.resolve(streamResponse(['data: {"error":"boom"}\n\n'])))
      );
      const { result } = renderHook(() => useSSE(handlers));
      act(() => result.current.startStream('t', [{ role: 'user', content: 'x' }]));
      await waitFor(() => expect(result.current.streaming).toBe(false));
      expect(handlers.onError).toHaveBeenCalled();

      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.resolve(hangingResponse()))
      );
      act(() => result.current.startStream('t', [{ role: 'user', content: 'x' }]));
      expect(result.current.streaming).toBe(true);
      act(() => result.current.stopStream());
      expect(result.current.streaming).toBe(false);
    });

    it('a silent re-attached stream whose generation already ended settles (reload / re-login)', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const handlers = {
          ...makeHandlers(),
          onInactive: vi.fn(),
          probeActive: vi.fn(() => Promise.resolve(false)),
        };
        vi.stubGlobal(
          'fetch',
          vi.fn(() => Promise.resolve(hangingResponse()))
        );
        const { result } = renderHook(() => useSSE(handlers));
        act(() => result.current.resumeStream('c1'));
        expect(result.current.streaming).toBe(true);
        await act(async () => {
          vi.advanceTimersByTime(12_500);
        });
        await waitFor(() => expect(result.current.streaming).toBe(false));
        expect(handlers.probeActive).toHaveBeenCalledWith('c1');
        expect(handlers.onInactive).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a re-attached stream that is still active keeps running', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const handlers = { ...makeHandlers(), probeActive: vi.fn(() => Promise.resolve(true)) };
        vi.stubGlobal(
          'fetch',
          vi.fn(() => Promise.resolve(hangingResponse()))
        );
        const { result } = renderHook(() => useSSE(handlers));
        act(() => result.current.resumeStream('c1'));
        await act(async () => {
          vi.advanceTimersByTime(12_500);
        });
        expect(handlers.probeActive).toHaveBeenCalled();
        expect(result.current.streaming).toBe(true);
        act(() => result.current.stopStream());
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('a live stream that goes silent after the provider finished settles (no stuck Stop)', async () => {
    const handlers = {
      ...makeHandlers(),
      onInactive: vi.fn(),
      probeActive: vi.fn(() => Promise.resolve(false)),
      liveSilenceMs: 60,
    };
    const enc = new TextEncoder();
    let sent = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({}),
          body: {
            getReader: () => ({
              read: () =>
                sent
                  ? new Promise(() => {})
                  : ((sent = true),
                    Promise.resolve({
                      done: false,
                      value: enc.encode(
                        'data: {"type":"conversation.created","conversationId":"c9"}\n\n'
                      ),
                    })),
              releaseLock() {},
            }),
          },
        })
      )
    );
    const { result } = renderHook(() => useSSE(handlers));
    act(() => result.current.startStream('t', [{ role: 'user', content: 'x' }]));
    expect(result.current.streaming).toBe(true);
    await waitFor(() => expect(result.current.streaming).toBe(false), { timeout: 2000 });
    expect(handlers.probeActive).toHaveBeenCalledWith('c9');
    expect(handlers.onInactive).toHaveBeenCalled();
  });
});
