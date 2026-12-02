# Storm Surge Learning Lab (experimental)
This branch is separate from the installed Vital Replay Viewer v0.1.2 update channel. It does not change its current warning thresholds or disciplinary review behavior.

## Run locally
Requires the same dependencies as the original 2D viewer (Node 18+, .NET 10 and access to Epic's replay downloader).
```sh
npm ci
node scripts/surge-lab.cjs selftest
node scripts/surge-lab.cjs probe
```
The last command uses all eight supplied replay codes by default; optional arguments override them. It temporarily instruments the vendored C# reader, builds the bridge, then downloads and parses each replay sequentially. Do not run concurrently with the viewer or another build. The source is restored on normal exit; if interrupted, recover the original from ReplayReader.cs.surge-lab-backup before rerunning. Rebuild the bridge normally after probing.

Outputs under data/surge-lab:
- summary.json: per-code parse success, candidate field names, errors, and counts.
- <code>.jsonl: candidate field schema names and raw packet payloads with demo timestamps, group and bit length where available.
- <code>.model.json: parsed replay, including storm phases and player timeline.

A candidate field name is not evidence that the property represents a warning or a cap. Unknown groups can expose names but may not expose raw payloads through this reader. This probe is name-based, not exhaustive. The absence of a match does not establish the absence of Surge events.

## Learn after decoding evidence
Use independently validated event observations, never the desktop viewer's computed banner. A decoded cap supplies an exact constraint. Actual activation at N alive gives an upper bound N-1. A clear caused by population dropping below the cap gives a lower bound N. Assign each event to the phase whose Surge is actually active, not merely the current storm phase. Do not use end-of-match or phase-change clears. Keep distinct rulesets in different playlist identifiers, even within a game build.

Example observation format (synthetic values only):
```json
[
  {"source":"verified-replay-event","build":"example","playlist":"trios-competitive","zone":5,"replay":"529d928f779c4dad9defa8d292fdc7b7","kind":"active","alive":51},
  {"source":"verified-replay-event","build":"example","playlist":"trios-competitive","zone":5,"replay":"2254e461cccd4666a5893eedac272de3","kind":"clear","reason":"population","alive":50}
]
```
```sh
node scripts/surge-lab.cjs learn observations.json
```
The learner records bounds, conflicts, and exact corroborated candidates supported by at least two distinct replay codes. It does not write production configuration or automatically normalize raw packet bytes into verified events. Corroboration is conditional on correct decoding, ruleset identity, and timing. Keep human review before adopting thresholds. No real replay has been processed in the development environment, and the C# build is not yet validated.
