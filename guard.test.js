import assert from 'node:assert/strict';
import test from 'node:test';
import { createGuard, isTurnLimitFailure, transcriptContent, assistantTurns } from './guard.js';

const settings = { providers: ['example-provider'], models: ['example-model'], threshold: 85 };
const signal = new AbortController().signal;
function fixture(count = 85, effect = 'reduce') {
  let visible = count;
  let calls = 0;
  const session = { id: 'fixture', surface: { replaceGeneration: 0 },
    deriveMessages: () => Array.from({ length: visible }, () => ({ role: 'assistant', content: [] })),
    requestHeader: () => ({ config: { provider: 'example-provider', model: 'example-model' } }),
  };
  const agent = { session };
  const compact = async () => {
    calls++;
    if (effect === 'throw') throw new Error('summary failed');
    if (effect !== 'no-progress') session.surface.replaceGeneration++;
    if (effect === 'reduce') visible = 1;
    return {};
  };
  const engine = { compactIfNeeded: compact, compactNow: compact };
  const payload = { agent, turn: 1, step: 1, signal, provider: 'example-provider',
    modelSelection: { provider: 'example-provider', model: 'example-model' },
    failure: { code: 'INVALID_REQUEST', message: 'API error (400): {"code":"session_turn_limit_exceeded"}' } };
  return { session, payload, guard: createGuard(engine, settings), calls: () => calls };
}

test('threshold and exact route: 84 passes, 85 compacts before downstream', async () => {
  for (const [count, expected] of [[84, 0], [85, 1], [105, 1]]) {
    const f = fixture(count);
    const decision = { kind: 'accept', messages: ['preserve'], startsRequestSeries: true };
    const actual = await f.guard.preStep(f.payload, async () => {
      assert.ok(assistantTurns(f.session) < settings.threshold);
      return decision;
    });
    assert.equal(actual, decision);
    assert.equal(f.calls(), expected);
  }
  const f = fixture(100);
  await f.guard.preStep({ ...f.payload, modelSelection: { provider: 'other', model: 'example-model' } }, async () => 'pass');
  assert.equal(f.calls(), 0);
});

test('empty provider configuration never compacts or intercepts errors', async () => {
  const f = fixture(105);
  const guard = createGuard({ compactIfNeeded: async () => assert.fail('must stay disabled') }, { ...settings, providers: [] });
  const decision = { kind: 'accept', startsRequestSeries: true };
  assert.equal(await guard.preStep(f.payload, async () => decision), decision);
  assert.deepEqual(await guard.requestError(f.payload, async () => ({ kind: 'downstream' })), { kind: 'downstream' });
});

test('an empty model scope matches all models only within selected providers', async () => {
  const f = fixture(105);
  let calls = 0;
  const guard = createGuard({ compactIfNeeded: async () => { calls++; throw new Error('selected provider'); } }, { ...settings, models: [] });
  await assert.rejects(guard.preStep({ ...f.payload, modelSelection: { provider: 'example-provider', model: 'another-model' } }, async () => 'pass'), /selected provider/);
  await guard.preStep({ ...f.payload, modelSelection: { provider: 'unselected', model: 'another-model' } }, async () => 'pass');
  assert.equal(calls, 1);
});

test('only the exact turn-limit error is recoverable', async () => {
  assert.equal(isTurnLimitFailure({ code: 'INVALID_REQUEST', message: 'invalid parameter' }), false);
  assert.equal(isTurnLimitFailure({ code: 'AUTH', message: 'session_turn_limit_exceeded' }), false);
  assert.equal(isTurnLimitFailure({ code: 'INVALID_REQUEST', message: 'not_session_turn_limit_exceeded_extra' }), false);
  assert.equal(isTurnLimitFailure({ code: 'session_turn_limit_exceeded' }), true);
  const f = fixture(100);
  assert.deepEqual(await f.guard.requestError(f.payload, async () => undefined), { kind: 'retry' });
  assert.equal(await f.guard.requestError(f.payload, async () => undefined), undefined);
  assert.equal(f.calls(), 1);
});

test('a pre-step compaction forbids a second compaction on the same failing step', async () => {
  const f = fixture();
  await f.guard.preStep(f.payload, async () => 'pass');
  assert.equal(await f.guard.requestError(f.payload, async () => undefined), undefined);
  assert.equal(f.calls(), 1);
  // The next successful tool step gets a fresh recovery budget.
  assert.deepEqual(await f.guard.requestError({ ...f.payload, step: 2 }, async () => undefined), undefined);
  assert.equal(f.calls(), 2); // no assistant-count reduction -> no retry
});

test('no generation progress, pruner-only progress, or summary failure never retries', async () => {
  for (const effect of ['no-progress', 'generation-only', 'throw']) {
    const f = fixture(100, effect);
    assert.equal(await f.guard.requestError(f.payload, async () => undefined), undefined);
    assert.equal(f.calls(), 1);
    assert.equal(await f.guard.requestError(f.payload, async () => undefined), undefined);
    assert.equal(f.calls(), 1);
  }
  const f = fixture(85, 'throw');
  await assert.rejects(f.guard.preStep(f.payload, async () => assert.fail('must not send')), /summary failed/);
});

test('cancellation and generic bad requests do not trigger summary calls', async () => {
  const f = fixture(100);
  const controller = new AbortController(); controller.abort();
  await f.guard.preStep({ ...f.payload, signal: controller.signal }, async () => 'cancelled');
  await f.guard.requestError({ ...f.payload, failure: { code: 'INVALID_REQUEST', message: 'bad argument' } }, async () => undefined);
  assert.equal(f.calls(), 0);
});

test('105 turns become transcript data with no native assistant or tool calls, retaining attachment references', () => {
  const image = { type: 'image', ref: { id: 'image-1' } };
  const messages = [{ role: 'user', content: [image] }];
  for (let i = 0; i < 105; i++) {
    messages.push({ role: 'assistant', content: [{ type: 'tool-call', id: `c${i}`, name: 'read', arguments: '{"path":"x"}' }],
      source: { replayState: { encrypted: 'not copied' } } });
    messages.push({ role: 'tool', toolCallId: `c${i}`, content: [{ type: 'text', text: `result ${i}` }] });
  }
  const content = transcriptContent(messages);
  assert.equal(content.filter(block => block.type === 'tool-call').length, 0);
  assert.equal(content.filter(block => block.type === 'image')[0], image);
  const text = content.filter(block => block.type === 'text').map(block => block.text).join('');
  assert.ok(text.includes('result 104'));
  assert.ok(text.includes('c104'));
  assert.equal(text.includes('not copied'), false);
  assert.deepEqual(messages[1].source, { replayState: { encrypted: 'not copied' } });
});

test('exact repeated limit errors cannot reach an unconditional downstream retry policy', async () => {
  const f = fixture(101);
  const alwaysRetry = async () => assert.fail('permanent limit failure must not reach downstream retry');
  assert.deepEqual(await f.guard.requestError(f.payload, alwaysRetry), { kind: 'retry' });
  assert.equal(await f.guard.requestError(f.payload, alwaysRetry), undefined);
  const failed = fixture(101, 'throw');
  assert.equal(await failed.guard.requestError(failed.payload, alwaysRetry), undefined);
});

test('native summarizer sees zero assistant turns, preserves usage, and rejects a truncated checkpoint', async t => {
  const { findHarnessManifest } = await import('./runtime.js');
  try { findHarnessManifest(); } catch (error) {
    if (error.code !== 'DSH_RUNTIME_NOT_FOUND') throw error;
    t.skip('Installed DSH runtime unavailable; run with the Desktop Electron executable or set DSH_INSTALL_DIR.');
    return;
  }
  const { default: TurnLimitGuard } = await import('./index.js');
  const agent = { options: {}, session: { id: 'same-session',
    requestHeader: () => ({ config: { provider: 'example-provider', model: 'example-model' } }), toolHistory: () => ({}) } };
  const messages = Array.from({ length: 105 }, (_, i) => ({ role: 'assistant',
    content: [{ type: 'tool-call', id: `call${i}`, name: 'read', arguments: '{}' }] }));
  let calls = 0;
  const fake = { config: { summarizationProvider: '', summarizationModel: '', maxTokens: 8192, modelPolicies: [] },
    ctx: { llm: { async *stream(options) {
      calls++;
      assert.equal(options.sessionId, 'same-session');
      assert.equal(options.purpose, 'compaction');
      assert.equal(options.maxTokens, 8192);
      assert.equal(options.messages.filter(m => m.role === 'assistant').length, 0);
      assert.equal(options.messages.some(m => m.content.some(b => b.type === 'tool-call')), false);
      assert.equal(options.tools, undefined);
      assert.ok(JSON.stringify(options.messages).includes('call104'));
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'A complete checkpoint.' } };
      yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } };
      yield { type: 'finish', reason: { kind: calls === 1 ? 'stop' : 'max-tokens' } };
    } } } };
  const summary = await TurnLimitGuard.prototype.summarize.call(fake, { messages }, agent, signal);
  assert.equal(summary.llmStreamCall, true);
  assert.equal(summary.usage.totalTokens, 110);
  assert.equal(summary.summary[0].text, 'A complete checkpoint.');
  await assert.rejects(TurnLimitGuard.prototype.summarize.call(fake, { messages }, agent, signal), /truncated/);
});

test('concurrent requests for one session share a single summary', async () => {
  const f = fixture();
  await Promise.all([f.guard.reduce(f.payload.agent, signal), f.guard.reduce(f.payload.agent, signal)]);
  assert.equal(f.calls(), 1);
});
