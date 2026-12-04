# DSH conversation turn guard

[简体中文](README.md) · [MIT License](LICENSE)

A local Host plugin for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness). It compacts configured conversations before a provider's turn limit and handles the exact `session_turn_limit_exceeded` error with at most one recovery retry.

For an API that rejects a conversation after 100 model replies, the default threshold is 85 visible assistant messages. The local conversation keeps its identity and full durable log. This adapts the client to the limit; it does not change the provider's rules. Summarization uses the configured model and consumes its normal API quota.

## Features

- Checks each model step, including multiple tool steps within one user turn.
- Requires explicit provider IDs; defaults to `providers: []`, so installing it alone does not compact anything.
- Can restrict protection to specific model IDs.
- Retries only the exact turn-limit error, once, and only after verifying that durable compaction reduced the visible assistant count below the threshold.
- Sends summary history as one user transcript, avoiding a summary request that itself contains 100 native assistant messages.
- Reuses DSH's tool-pairing validation, compaction transaction, durable history replacement, and truncation checks.
- Preserves native token-pressure compaction. No additional API key or external service is needed.
- Makes no model requests on installation and does not scan or recover selected private sessions on startup.

## Compatibility

Verified with **DSH Desktop 0.2.2-rc.5**. The package metadata and runtime check intentionally require that exact DSH version because the plugin reuses the installed `BasicCompactionEngine`. Review compatibility before using another DSH version.

Development checks require **Node.js 24.9.0 or later**. There are no separate npm dependencies to install. CI uses mock tests and never calls a model. The optional installed-DSH integration test explicitly skips when the DSH runtime is unavailable.

## Install

1. Download and extract this repository, or clone it:

   ```sh
   git clone https://github.com/mushao1/dsh-turn-limit-guard.git
   ```

2. In DSH, select **Plugins → Add plugin** and choose the local repository directory.
3. Configure the affected provider. Edit [cordis.patch.yml](cordis.patch.yml) before installation, or update the plugin configuration through DSH's configuration UI after installation:

   ```yaml
   - insert:
       - id: local-turn-limit-guard
         name: '@local/dsh-turn-limit-guard'
         isolate:
           compaction: true
         config:
           providers: [your-provider-id]
           models: []
           threshold: 85
           summaryMaxTokens: 8192
           statusFile: ''
   ```

Replace `your-provider-id` with the configured provider **ID**, not its display name. An empty `models` array matches every model under the selected providers; use exact model IDs to narrow it.

Local directory installation normally links the directory, so keep it in place. Apply configuration changes through DSH's plugin management flow. JavaScript changes to an already loaded plugin may require restarting DSH. Do not manually install packages inside DSH's profile directory.

If you already use a customized package with the same name, you can keep it. To switch to this version, back up its configuration, then remove the old bundle through DSH before installing this one to avoid a package-name conflict.

## Configuration

| Field | Default | Meaning |
| --- | --- | --- |
| `providers` | `[]` | Provider IDs to protect. Empty disables proactive compaction and error recovery. |
| `models` | `[]` | Optional exact model IDs; empty matches all models in the selected providers. |
| `threshold` | `85` | Visible assistant messages that trigger compaction; integer `5–90`. Leave headroom below the provider's limit. |
| `summaryMaxTokens` | `8192` | Summary output cap; integer `2048–32768`. Truncated checkpoints are rejected. |
| `statusFile` | `''` | Optional local diagnostic path. Disabled by default. It stores only the latest event, including a local session ID, counts, or an error summary; do not publish it. |

## How it works

[guard.js](guard.js) owns route matching, turn counting, single-flight compaction, and per-step retry guards. [index.js](index.js) connects the guard to `agent/pre-step` and `agent/request-error` and overrides the supported summarization hook. [runtime.js](runtime.js) resolves dependencies from the active DSH installation, without a second Cordis installation or personal machine paths.

At the threshold, a separate isolated compaction service uses DSH's existing balanced-region selection and durable replacement. Its summarizer serializes historical roles and content into one user transcript, while retaining image/file attachment references. Provider replay metadata and private scratch reasoning are not copied into that transcript.

If a request returns the exact turn-limit error, the guard allows one compaction attempt for that step. It retries only when the replacement generation increases and the visible assistant count both decreases and falls below the threshold. Repeated errors and failed compaction stop this recovery path instead of delegating to an unconditional retry policy.

An existing over-limit conversation can be compacted before its next request. The plugin does not enumerate historical conversations or run a selected-session recovery job at startup.

## Limits

- A turn is a **currently visible assistant message**, not a human message or the total number of requests recorded in the session log.
- This works for limits that can be relieved by summarizing input history. A provider that permanently counts calls against a server-side session identity may still reject requests.
- Summaries are lossy. DSH retains the full original log, but future model calls primarily use the checkpoint and retained recent context.
- Flattening history can reduce prefix-cache reuse. Very large inputs remain subject to the model's context window; this plugin does not implement chunked summarization.
- Ordinary parameter errors, authentication failures, and unrelated `INVALID_REQUEST` errors are not treated as turn-limit errors.
- Disabling the plugin stops future protection; it does not undo checkpoints already committed to a conversation.

## Development

```sh
npm test
npm run check
```

For Desktop integration tests, set `ELECTRON_RUN_AS_NODE=1` and use the DSH Electron executable to run the Node tests. If automatic discovery fails, set `DSH_INSTALL_DIR` to the directory containing `@deepseek-ai/dsh/package.json`. An ordinary Node executable cannot read files inside `app.asar`.

Tests cover route isolation, threshold boundaries, precise error matching, cancellation, single-flight behavior, retry bounds, failed reductions, transcript conversion, and runtime discovery. The optional DSH test uses a mock stream to check the installed summarizer wrapper, usage handling, and rejection of truncated summaries. It does not spend API quota.

Issues and pull requests are welcome. Include the DSH version, sanitized configuration, and error code. Remove keys, full transcripts, personal directories, and session identifiers from reports.

## License

[MIT](LICENSE). This is an independent community plugin, not an official DSH plugin. It uses installed DSH modules through the extension interfaces.
