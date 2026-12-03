# Private GPU worker image: sealed, offline build inputs

## Scope and status

Artist workflow: the selected recording's **exact prepared WAV → original-author
transcription → retained evidence and reviewable ABC**, connected to the existing
private job transport. This directory packages that worker; it does not select a
new transcription implementation or change Song state, authentication, provider
enablement, or the existing T4 execution policy.

**Prepared code, not a built or deployed image.** No Docker executable, complete
matching-base author dependency tree, full model cache, or sealed dependency
receipt was available for this change. No image build, GPU execution, push, cloud
resource, managed-identity grant, or application acceptance is claimed. The
retained probe's top-level requirements are not a transitive dependency lock.
The offline-only recipe requires a separately reviewed, complete offline bundle
and refuses to fall back to a resolver, mutable download, or live bootstrap.
A usable **source-only, explicitly online acquisition → sealed → offline image**
path is provided in [ACQUISITION.md](ACQUISITION.md) and
`Dockerfile.acquire-and-build`; it can run on an approved ACR builder without local
Docker or preexisting multi-gigabyte inputs. It has not been executed. Its Python
transitive resolution is captured and sealed, not claimed byte-reproducible.

The chosen reproducibility boundary is a **sealed build context**. It hashes every
file byte, size and executable bit, the full effective Python package inventory,
all installed Node dependency bytes, source bytes, and complete required model
snapshots. It is not a claim that different Docker engines produce a byte-for-byte
identical OCI image; record the actual local image ID and, after any separately
authorized publication, the actual registry manifest digest.

## Fixed inputs

[`input-pins.json`](input-pins.json) records:

- `linux/amd64` PyTorch base:
  `docker.io/pytorch/pytorch@sha256:dab81780fd94483b67b4b5679cc0024939b08e48540d39476d284cb29002ed69`
- Official Node **24.19.0**, `node-v24.19.0-linux-x64.tar.xz`, SHA256
  `14b342e71204f811bde6153be8e04b62aef63c236fef92b55f9c83154b409647`.
  Only its verified `bin/node` member is installed; npm is unnecessary at runtime.
- Original SheetSage2 revision `398b22834dac7dd05e09b9c4e40a39fc479ec502`,
  all 20 source/config files, and adapter weights SHA256
  `b235f68091a5f5b644000f2b5acb57d1e70432aca2b34ab1b9cf27236e1f4274`.
- Original MERT-v2-FullSong revision `d8ba1c745e733b3908ce6ad16ebeb17ac7600a42`,
  all three source/config files, and parent weights SHA256
  `e6dd2ab187d6dd62b6521cd7d8f932e237acf0c5757745a7232082e28391350d`.
- The unchanged `requirements-author.txt` and both source-manifest hashes.
- Control-plane direct dependency versions from the retained `pnpm-lock.yaml`:
  Azure identity `4.13.3`, Azure storage-blob `12.34.0`, mssql `12.7.2`,
  and undici `8.10.2`. Every transitive installed file must also be sealed.

The base and official Node pins match the retained
`../live-transcription-probe/author-runtime-probe`; that probe is not modified or
executed by this recipe. Do not reuse its online `pip install` / conda bootstrap
as an immutable build procedure.

## Required offline inputs, before sealing

Use trusted, already prepared artifacts, with retained provenance. An existing
matching-base, qualified environment can supply these; a newly resolved
unreviewed environment cannot be presented as the old qualified environment.
If inputs do not exist, stop this offline-only route and use the separately
authorized [explicit acquisition path](ACQUISITION.md). No online acquisition is
silently triggered by the offline Dockerfile.

1. **Author overlay:** the entire site-packages directory from an already prepared
   `/opt/author` virtual environment on the exact base image above, Linux x86_64,
   Python 3.10 or 3.11, with `--system-site-packages`. Inherited PyTorch/base package
   bytes are pinned by the base digest. All added/overriding package bytes are
   pinned by the seal. Capture the effective inventory using that environment's
   Python as shown below. No `--user` packages, editable/path-dependent installs,
   missing shared libraries or unrecorded overlays are acceptable. The build
   compares the complete effective inventory and runs `pip check` and real imports;
   missing native/system dependencies fail instead of triggering apt/conda.
2. **Standalone Node tree:** a complete, production Linux x86_64
   `services/control-plane/node_modules` export including every transitive runtime
   package. Internal symlinks are flattened. Links outside the supplied tree are
   rejected, so a bare pnpm workspace symlink tree is insufficient; supply an
   already materialized standalone tree, with its trusted creation provenance.
   The image keeps it at `/opt/service-road/services/control-plane/node_modules`
   so shared source imports and the worker's service-rooted `createRequire` agree.
3. **Complete model cache:** both hash-pinned snapshots, including the two
   `model.safetensors` files. Existing Hugging Face snapshot-to-blob symlinks may
   resolve only inside this supplied cache. The seal copies only the 25 required
   source/config/weight files as regular files, in the original pinned snapshot
   layout; no cache refs, authentication token, or unrelated model is included.
4. **Official Node archive:** exact bytes matching the pin above. Merely having
   `node --version` return the expected version is insufficient.
5. **Source checkout:** final worker files and the existing transcription adapter,
   manifests, requirements, schema, shared control-plane `.mjs` source, package
   manifests and lockfile. Sealing copies an explicit allowlist, never `.env`,
   user audio, work directories, Git metadata or the entire checkout.

Capture the Python receipt **inside that already prepared matching-base
environment**, with this repository available there. This is metadata inspection,
not installation, weight loading, or GPU initialization:

```sh
timeout --signal=TERM --kill-after=10s 2m /opt/author/bin/python -I \
  /source/infra/transcription/worker-image/sealed_bundle.py capture-python \
  --requirements /source/infra/transcription/requirements-author.txt \
  --output /prepared/python-receipt.json
```

The receipt records every effective installed distribution including inherited
base packages. It is compared against the installed result during the build.
Keep the original environment/artifact provenance alongside this receipt. The
receipt is operator-supplied provenance, not cryptographic remote attestation.

## Exact bounded procedure

No command below acquires packages, weights or credentials. Use a private local
working directory, at least enough disk for the inputs, a 32 GiB sealed context,
and Docker's intermediate/final layers. The tool rejects more than 200,000 files
or 32 GiB per context. Run from the checkout root with complete prepared inputs:

```sh
timeout --signal=TERM --kill-after=30s 60m python3 -I -S \
  infra/transcription/worker-image/sealed_bundle.py seal \
  --repo "$PWD" \
  --python-site-packages /prepared/author-site-packages \
  --python-receipt /prepared/python-receipt.json \
  --node-modules /prepared/control-plane-node_modules \
  --node-archive /prepared/node-v24.19.0-linux-x64.tar.xz \
  --model-cache /prepared/hub-cache \
  --output /prepared/sealed-context-001
```

A success prints `sealedContextSha256`. Retain that exact digest outside the
context in the build/change record. The expected digest is mandatory for both
verification and build: never calculate a new digest from an altered context and
call it the original seal. Any source or dependency edit requires a fresh seal,
review and build. A failed/partial context has no successful receipt; discard it
only through an authorized cleanup or use another new directory.

```sh
python3 -I -S infra/transcription/worker-image/sealed_bundle.py verify \
  --context /prepared/sealed-context-001 \
  --expected-sha256 RETAINED_64_CHARACTER_SHA256

infra/transcription/worker-image/build.sh \
  /prepared/sealed-context-001 \
  RETAINED_64_CHARACTER_SHA256 \
  service-road-transcription:sealed-001
```

`build.sh` requires Docker, GNU `timeout`, and the **already present exact base**.
It verifies the seal before Docker, builds `linux/amd64` with `--network=none`
and `--pull=false`, and enforces a 30-minute build deadline plus 30-second kill
grace. It does not pull explicitly or push anything. Docker may still inspect
registry metadata to resolve its digest-pinned `FROM`; an entirely air-gapped
builder must be preloaded/configured by its operator. `--network=none` isolates
build commands, not the Docker daemon itself.

The Dockerfile anchors `SHA256SUMS` to the supplied seal before running any copied
Python helper. It then repeats full inventory/pin validation. No package manager
install, download command, mutable tag, alternate source, external Dockerfile
frontend, remote `ADD`, or runtime fetch exists. It creates a venv using only the
base's stdlib (`--without-pip --system-site-packages`), copies sealed package bytes,
checks the full environment, imports required Python and Node modules with
`NODE_ENV=production` (including the actual worker without running its main), verifies
Node's version, and parses the entrypoint files without starting the worker.

A successful local build writes adjacent `.iid` and `.build-receipt.json` files.
The local image ID is **not** substituted for a registry manifest digest. The
receipt leaves `registryDigest:null`, `pushed:false`, `deployed:false`,
`gpuQualified:false`, and `ownerAccepted:false`.

## Runtime layout and restrictions

```text
/opt/author/bin/python                 pinned-base venv + sealed overlay
/opt/node/bin/node                     verified official Node executable
/opt/author-cache/                     pinned, read-only model snapshots
/opt/service-road/infra/transcription/ original author adapter and manifests
/opt/service-road/infra/transcription/worker-image/supervisor.py
/opt/service-road/infra/transcription/worker-image/runtime.mjs
/opt/service-road/infra/transcription/worker-image/blob-store.mjs
/opt/service-road/services/control-plane/src/
/opt/service-road/services/control-plane/node_modules/
/opt/worker-build/                     seal, inventory, pins, build-check receipt
/work                                 per-execution writable working directory
/tmp                                  per-execution scratch/dynamic module cache
```

The final image runs UID/GID **10001:10001**. Application, dependency and model
files remain root-owned and nonwritable to it. The base's existing GPU libraries
are preserved. In a separately authorized execution, use a read-only root
filesystem and private writable `/work` and `/tmp`, with the approved T4 profile
and bounded worker/job watchdogs. No HTTP port is exposed by this image.

HF offline flags, `local_files_only=True` in the adapter, disabled implicit tokens
and the pinned full cache prohibit model downloads. This is not an egress firewall:
the separate Node worker legitimately needs its explicitly configured managed
identity and authorized Blob endpoints. Configure that network boundary in the
approved deployment; never give arbitrary model code cloud credentials. The
supervisor/runtime define the actual child-environment boundary.

There are no embedded cloud resource IDs, connection strings, signed URLs,
managed-identity grants, registry credentials or user files in the recipe. The
sealer rejects credential/configuration-like filenames, but that is not a
substitute for reviewing the supplied dependency artifacts for secrets or unsafe
code. Sealing arbitrary bytes does not establish trustworthy provenance.

## Remaining gates

- Supply and review the complete matching-base offline dependency artifacts,
  their provenance and effective Python receipt. No frozen transitive Python
  environment has been fabricated from the top-level requirements.
- Supply the complete pinned model cache and exact official Node archive.
- Run and retain the actual sealed-context build and offline import checks on a
  suitable Docker builder. Local script/unit checks do not establish this.
- Review intended-use model terms, actual image/registry digest, scoped existing
  identity/storage permissions and private job configuration under their own
  approval gates. Do not widen authentication or create resources incidentally.
- Separately authorized live T4 execution must establish import/native-library
  compatibility, exact input/evidence binding, kill/cancellation behavior,
  recovery, and actual musical review. No such result follows from image assembly.

## Rerunnable packaging checks

```sh
python3 -I -S -m unittest discover \
  -s infra/transcription/worker-image/tests -p test_sealed_bundle.py -v
bash -n infra/transcription/worker-image/build.sh
```

The 28 stdlib packaging tests cover path/secret exclusion, normalized permissions,
hashes, symlink escape/cycles, byte bounds, changed/excess content, original pins,
explicit online gating, minimal source-context creation and recipe separation.
They use synthetic files and source copies only. They do not establish successful
public acquisition, Docker/ACR assembly, dependency imports in the pinned base,
model initialization or GPU qualification.
