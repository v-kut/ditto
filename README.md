# ditto

Shazam-style audio fingerprinting comparing STFT, CQT, and NN front ends.

EE 342 final project by Vsevolod Kutsyn and Eric Liu.

> What is the shortest and most distorted audio clip a Shazam-style fingerprinter can still identify, and what happens when the clip is not in the database?

## Setup

### Site (`site/` requires [Bun](https://bun.sh)):

```bash
cd site && bun install && bun run dev
```

### Python & Notebook (Python 3.15 via [uv](https://docs.astral.sh/uv/)):

```bash
uv sync && uv run jupyter lab
# Course JupyterHub:
pip install -r requirements.txt
```

## Structure

| Path           | What's there                                                 |
| :------------- | :----------------------------------------------------------- |
| `experiments/` | Python prototypes for testing STFT, CQT, and NN approaches   |
| `notebooks/`   | JupyterHub submission ([ditto.ipynb](notebooks/ditto.ipynb)) |
| `data/`        | Dataset provenance & manifests (audio binaries gitignored)   |
| `figures/`     | Talk & web figures exported from the notebook                |
| `slides/`      | Talk slides source and PDF deliverable                       |
| `docs/`        | Project notes and [AI audit log](docs/ai-audit-log.md)       |
| `site/`        | [ditto.vkut.me](https://ditto.vkut.me/) (Astro on Workers)   |

## License

MIT. © 2026 Vsevolod Kutsyn and Eric Liu. Labelled per [REUSE](https://reuse.software); see [REUSE.toml](REUSE.toml) and [LICENSES/MIT.txt](LICENSES/MIT.txt).
