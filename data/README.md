# Dataset & Audio Assets

The audio is not included in this repository as it is copyrighted and about 674 MB.

## What we used

20 tracks by The Neighbourhood, lossless FLAC at 44.1 kHz. The notebook resamples them to 11,025 Hz.

| Album                        | Tracks                                                                              |
| :--------------------------- | :---------------------------------------------------------------------------------- |
| I Love You․                  | Afraid, Sweater Weather, Flawless, A Little Death, Wires                            |
| Wiped Out!                   | Cry Baby, The Beach, Baby Came Home 2 / Valentines, Daddy Issues, R.I.P. 2 My Youth |
| The Neighbourhood            | Scary Love, Nervous, Void, Softcore, You Get Me So High, Reflections, Compass       |
| Chip Chrome & The Mono-Tones | Stargazing, Pretty Boy                                                              |
| Fallen Star                  | Fallen Star                                                                         |

## Layout

`notebooks/ditto.ipynb` finds the audio with `Path("../data/The Neighbourhood").rglob("*.flac")`, so the files must follow this layout:

```text
data/<Artist>/<Album>/<NN - Title>.flac
```

For example: `data/The Neighbourhood/I Love You․/02 - Afraid.flac`. The demo cell uses the 4th file in sorted order, which is `02 - Afraid.flac`.

## Reproducing

To re-run the notebook, supply your own copies of these tracks in the layout above. Any set of FLAC files works for the pipeline, but the figures and numbers in the notebook will then differ from ours. Without the audio, the notebook's saved outputs are the record of our results.
