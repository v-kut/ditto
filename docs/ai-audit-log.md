# AI Audit Log

## Tools Used

- Gemini Neon
- Claude Opus 5.5

Used for notebook cleanup, plotting helpers, and porting the matcher to TypeScript (`site/src/lib/shazam.ts`) for the live web demo (`ditto.vkut.me`).

## Caught Mistakes

### 1. CQT vs. `librosa.cqt` scaling mismatch (2026-12-06)

When adding an independent check against `librosa.cqt`, the AI wrote a flattened global correlation check (`> 0.90`). It failed at `0.88` because our CQT kernel uses $1/N_k$ (L1) scaling while `librosa.cqt` uses $1/\sqrt{N_k}$ (L2) scaling. Running the notebook tripped the assertion. Checking per-bin amplitude ratios against $\sqrt{N_k}$ showed the exact factor.

Fix: Switched to per-bin correlation across all 84 CQT bins (`median = 0.9989`, `min = 0.9962`).

### 2. Escaped newlines breaking cells during refactors (2026-12-08)

AI-assisted notebook edits expanded `\r` and `\n` into literal newlines inside f-strings, which broke reformatting and threw `SyntaxError`s, and a parameter-moving edit dropped `HOP = 256` from the STFT cell. Caught while running the cells in Jupyter Lab.

Fix: Fixed the escaped strings, put `HOP = 256` back in Section 2.1, and verified a clean `Run All`.

### 3. Landmark plotting slice bug (2026-12-08)

The landmark plotting loop sliced `hashes[i * 5 : i * 5 + 5]` per peak, which silently assumed every peak had 5 pairs and broke on the last 4 peaks (and drew thousands of separate Matplotlib lines). Caught by reading through the plotting code during cleanup.

Fix: Replaced the loop with `LineCollection` directly over `hashes`.
