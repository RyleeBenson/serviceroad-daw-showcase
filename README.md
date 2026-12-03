# Service Road DAW

A browser music workstation where AI generation is one of the tools. You bring in or generate audio parts, keep the takes that work, and build a song around them on one shared **song map**: tempo, key, sections and chords.

## What it does

- **Create a full song from a description.** YuE2 renders on GPU and returns a playable take.
- **Audio cards.** Upload or record audio, select a region, and assign it a job ("use this as the snare for the verse").
- **Riff to score.** SheetSage2 transcribes a selected region into tempo, key, meter and chords.
- **Stepwise planning.** Sources become a song map, then a part list, then each part is rendered one at a time, so a long song never depends on one model call.
- **Back-end engines:** six-stem separation (HTDemucs), reconstruction, continuation and export.

## Architecture

```mermaid
flowchart LR
  UI["Web app<br/>SvelteKit on Cloudflare Pages"] -->|/control proxy| API["Control API<br/>Node, Azure Container Apps"]
  API --> SQL[(Azure SQL)]
  API --> BLOB[(Blob storage)]
  API -.notify.-> W["Worker"]
  W --> LLM["Planner<br/>Azure AI Foundry"]
  W --> GPU1["GPU job<br/>YuE2 renders, SheetSage2"]
  W --> GPU2["GPU job<br/>stems, reconstruction, continuation"]
```

- **Web (`apps/web`):** SvelteKit on Cloudflare Pages, with Pages Functions proxying to the control API behind Cloudflare Access.
- **Control plane (`services/control-plane`):** a Node service that owns songs, takes, jobs and provenance, with integrity checks on every artifact it hands back.
- **GPU workers (`infra/`):** containerized jobs on NVIDIA T4/A100 Azure Container Apps job profiles for rendering, transcription, stem separation and continuation, with inputs and outputs through blob storage.
- **Infrastructure as code** for Azure and Cloudflare under `infra/`.

## Engineering notes

- Long generation runs as asynchronous GPU jobs with sealed input bundles and verified outputs, so a result can't be mixed up with another request's.
- Provenance is tracked for every take (which source, which model, which settings), so a good result can be reproduced exactly.
- Monorepo with pnpm workspaces, and tests for the control plane, the workers and the web app.

## Stack

SvelteKit · TypeScript · Node · Python · Azure Container Apps (GPU jobs) · Azure SQL · Azure Blob Storage · Azure AI Foundry · Cloudflare Pages + Access · Docker · YuE2 · SheetSage2 · HTDemucs

---

Built by Rylee Benson / Service Road. This is a cleaned public copy for portfolio review: infrastructure identifiers and private history are removed.

© 2026 Service Road. All rights reserved. The source is shared for review, not licensed for reuse. Third-party models keep their own licences.
