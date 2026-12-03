# sr-stems-t4 — six-stem separation on a T4

BS-RoFormer SW (`BS-Roformer-SW.ckpt`, via python-audio-separator 0.48.0) splits audio into drums, bass, other, vocals, guitar and piano. MVSEP guitar score is 9.0, against 5.2 for HTDemucs six-stem. The licence is undeclared by its author; Service Road is personal, non-commercial use.

- **Image:** `srdawcpua4211249wus3.azurecr.io/service-road-stems`. Build with `az acr build -r srdawcpua4211249wus3 -t service-road-stems:<git-sha> --platform linux/amd64 infra/stems`, then pin the digest in `control-runtime.json`.
- **Job:** `<resource-group>/sr-stems-t4` on the `music-t4` profile: manual trigger, no retries, 30 min replica timeout.
- **Identity:** `id-sr-stems-t4` has AcrPull plus Storage Blob Data Contributor limited by condition to `stems-jobs/`. The app runtime identity can start, read and stop only this job.
- **Protocol:** the control plane writes `stems-jobs/v1/requests/<jobId>/{input.wav,request.json}` and starts one execution with `STEMS_REQUEST_BLOB`, `STEMS_REQUEST_SHA256` and `STEMS_OUTPUT_PREFIX`. The job writes `stems-jobs/v1/outputs/<jobId>/<stem>.wav`, then `receipt.json` last. All writes are create-only. `dispatch.json` records the execution so that a retry never starts a second one.
- **First run (31 Oct 2026):** Pantera 0:50–1:05 (15 s). The split took 18 s on the Tesla T4 after a 4.7 s model load; the whole execution took about 3 min including the first image pull.
