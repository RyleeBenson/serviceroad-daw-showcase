# Native transcription security derivative provenance

Audit-only source context for successful ACR build dsk. Recorded start: 2026-10-21T04:49:12.378550+00:00; finish: 2026-10-21T04:54:48.153207+00:00; allocation: two CPU. This receipt records release-owner readback of the actual build logs and registry output, not a rerun by this source-packaging step.

Qualified output digests in the same registry/repository:
- Whole-source: sha256:ea2116c92a265f2b169dbdc5d975d67b436fb5e7e5f13145dfad12fe7e1fd4e0.
- Legacy: sha256:24a5fab5527cbe2e48442e220c1ac12f5fb4b4dde09dab5c7ec8845b48049e7f.

Both images installed Ubuntu Jammy ca-certificates 20260816ubuntu0.22.04.1. All four pip checks passed. Each image passed 14 Node, 28 author-Python, 28 Conda-Python and 28 author-Python-without-trust-environment TLS checks: 196 total checks. Protected-tree and inventory assertions passed. No GPU/model inference, production promotion or musical acceptance is claimed.

The eight accompanying context files are exact reviewed build inputs, not imported application modules and not a deployment script automatically executed by the control plane. The task builds two security-only derivatives with an 1800-second outer bound, zero retries, and no model or GPU invocation.

Immutable application bases:
- Whole-source: service-road-transcription@sha256:dfbff6e2d0bbb878fe02cf9f1d47f6e3aca19df8b8a315062dde20a4b049dc02; runtime source 570a014927bf846804617682a1f0f9f81be59542.
- Legacy: service-road-transcription@sha256:da81383d719d5f92897182579008530f4f6d3de0cbe7f15ae99b35e65ee08342; runtime source 209883abeba35e06d723a7522b68377d9424ef52.

Registry: srdawcpua4211249wus3.azurecr.io. Each Dockerfile preserves its own application's runtime/model identity and patches Ubuntu 22.04 system trust plus the exact certifi/pip packages in both Python environments. Existing Node options are preserved. Byte/mode/link protection receipts and actual-user TLS gates must succeed before an output image may qualify. DNS/timeouts are failures, not certificate rejection.

Original uploaded context archive SHA-256: a8e239b235364fc25ec497df5eb5e4a46f5d21df7ffe9d88d6e53a1018b4e944. ACR task configuration uses the actual run ID as its fresh security-layer nonce. Do not replay this historical context or mutable output tags as an implicit authorization to build or deploy. The release owner must separately retain actual immutable output digests and qualified receipts.

These files sit outside the CPU Docker context. CPU release provenance pins the complete repository tree, so it records this audit source without adding it to the CPU image. They do not change either inherited native application source tree or create a reason to rebuild those application/model layers.
