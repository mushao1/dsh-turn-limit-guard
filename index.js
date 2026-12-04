import fs from 'node:fs';
import path from 'node:path';
import { createGuard, transcriptContent } from './guard.js';
import { harnessRequire } from './runtime.js';

const requireDsh = harnessRequire();
const { BasicCompactionEngine } = requireDsh('@deepseek-ai/dsh-compaction-basic');
const { createUserMessage } = requireDsh('@deepseek-ai/dsh-llm');
const schemaModule = requireDsh('@deepseek-ai/schemastery');
const z = schemaModule.default ?? schemaModule;

/** An isolated companion service; the agent's native compaction service is unchanged. */
export default class TurnLimitGuard extends BasicCompactionEngine {
  static inject = ['llm', 'tokenMeter', 'sessions'];
  static Config = z.object({
    providers: z.array(z.string()).default([]),
    models: z.array(z.string()).default([]),
    threshold: z.number().step(1).min(5).max(90).default(85),
    summaryMaxTokens: z.number().step(1).min(2048).max(32768).default(8192),
    statusFile: z.string().default(''),
  });

  constructor(ctx, config = {}) {
    const settings = { providers: [], models: [], threshold: 85, summaryMaxTokens: 8192, statusFile: '', ...config };
    super(ctx, { auto: false, maxTokens: settings.summaryMaxTokens, compactionRetries: 0, maxOverflowRetries: 0 });
    this.settings = settings;
    this.lifecycle = new AbortController();
    this.active = new Set();
    this.guard = createGuard(this, settings, (phase, facts) => this.report(phase, facts));
    const track = task => {
      this.active.add(task);
      task.then(() => this.active.delete(task), () => this.active.delete(task));
      return task;
    };
    const scopedPayload = payload => ({ ...payload, signal: AbortSignal.any([payload.signal, this.lifecycle.signal]) });
    ctx.on('agent/pre-step', (payload, next) => track(this.guard.preStep(scopedPayload(payload), next)), { prepend: true });
    ctx.on('agent/request-error', (payload, next) => track(this.guard.requestError(scopedPayload(payload), next)), { prepend: true });
    ctx.effect(() => async () => {
      this.lifecycle.abort(new Error('Turn-limit guard unloaded'));
      await Promise.allSettled([...this.active]);
    });
    ctx.logger.info(settings.providers.length
      ? `turn-limit guard ready: threshold=${settings.threshold}, providers=${settings.providers.join(', ')}`
      : 'turn-limit guard idle: configure providers to enable protection');
  }

  async summarize(input, agent, signal) {
    // The shipped summarizer appends its directive and retains truncation checks,
    // usage, session identity, transaction locking, and durable replacement.
    return super.summarize({ messages: [createUserMessage({
      source: { kind: 'user' }, content: transcriptContent(input.messages),
    })] }, agent, signal);
  }

  report(phase, facts) {
    this.ctx.logger.info(`turn-limit guard: ${phase} (${facts.sessionId})`);
    if (!this.settings.statusFile) return;
    try {
      const status = { phase, ...facts, threshold: this.settings.threshold, updatedAt: new Date().toISOString() };
      fs.mkdirSync(path.dirname(this.settings.statusFile), { recursive: true });
      fs.writeFileSync(this.settings.statusFile, JSON.stringify(status, null, 2) + '\n');
    } catch (error) {
      this.ctx.logger.warn(`Cannot save turn-limit diagnostics: ${error.message}`);
    }
  }
}
