#!/usr/bin/env python3
"""Exact pinned headers/protocol functions + synthetic model/tokenizer doubles.

No NN inference, network, build service, model download, or live product mutation.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
SEMANTIC = HERE.parent
ROOT = SEMANTIC.parent.parent
PINNED = ROOT / "audio-route-runtime-20261025"
OUT = SEMANTIC / "checks"
OUT.mkdir(exist_ok=True)

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

expected = {
    "yuey-autoregressive.h": "1b2659ce45961c5ea2a81b3bec50a58e54eaa8ed18b73339ccfcf8528ea7d220",
    "yuey-generation-pinned.h": "40e7e91da0de45fdf25f4ca0f6c341413859465830c5ad414c1661efd32bc438",
    "yuey-generation.cpp": "66dde818eab100ea3c4eecc70af32fd0432617d3d2be12ac4e4cb95884f71b2e",
}
for name, digest in expected.items():
    if sha(PINNED / name) != digest:
        raise RuntimeError(f"pinned source changed: {name}")

# This exact source slice contains all five native protocol functions, not a
# hand-reimplemented protocol fixture. Only tokenizer/model behavior is fake.
source = (PINNED / "yuey-generation.cpp").read_text()
start = source.index("const char * generation_instruction(")
end = source.index("GenerationPackageInfo inspect_generation_package(", start)
protocol = source[start:end]
prelude = '''#include "yue2/generation.h"
#include "yue2/tokenizer.h"
#include <cmath>
#include <stdexcept>
namespace yue2 {
namespace {
void append(std::vector<std::int32_t>& a, const std::vector<std::int32_t>& b) {
    a.insert(a.end(),b.begin(),b.end());
}
void validate_abc_ids(const std::vector<std::int32_t>& ids) {
    for (auto id:ids) if (id<0 || id>=kEodToken) throw std::invalid_argument("bad ABC");
}
}
'''
results = []
with tempfile.TemporaryDirectory(prefix="source-developed-offline-") as temporary:
    tmp = Path(temporary)
    include = tmp / "include" / "yue2"
    include.mkdir(parents=True)
    shutil.copy2(PINNED / "yuey-generation-pinned.h", include / "generation.h")
    shutil.copy2(HERE / "stub_tokenizer.h", include / "tokenizer.h")
    (tmp / "native_protocol.cpp").write_text(prelude + protocol + "\n}\n")
    for patched in (False, True):
        header = (SEMANTIC.parent / "checks/prefill-patched-source/include/yue2/autoregressive.h"
                  if patched else PINNED / "yuey-autoregressive.h")
        if not header.exists():
            raise RuntimeError(f"reviewed prefill header missing: {header}")
        shutil.copy2(header, include / "autoregressive.h")
        binary = tmp / ("test_patched" if patched else "test_pinned")
        command = ["g++", "-std=c++17", "-O1", "-g", "-Wall", "-Wextra", "-Werror",
                   "-fsanitize=address,undefined", "-fno-omit-frame-pointer",
                   "-I" + str(tmp / "include"), "-I" + str(SEMANTIC), "-I" + str(HERE)]
        if patched:
            command.append("-DSERVICEROAD_YUE2_BOUNDED_PREFILL=1")
        command += [str(SEMANTIC / "source_developed_sections.cpp"),
                    str(tmp / "native_protocol.cpp"), str(HERE / "stub_model.cpp"),
                    str(HERE / "test_sections.cpp"), "-o", str(binary)]
        compile_result = subprocess.run(command, text=True, capture_output=True)
        if compile_result.returncode:
            raise RuntimeError(compile_result.stdout + compile_result.stderr)
        # Workspace tracing is incompatible with LeakSanitizer's ptrace scan.
        # Keep address/undefined-behavior checks; do not claim leak checking.
        run = subprocess.run([str(binary)], text=True, capture_output=True,
                             env={**os.environ, "ASAN_OPTIONS": "detect_leaks=0"})
        (OUT / ("patched-stub-tests.log" if patched else "pinned-stub-tests.log")).write_text(run.stdout + run.stderr)
        if run.returncode:
            raise RuntimeError(run.stdout + run.stderr)
        expected_ids = hashlib.sha256(struct.pack("<6i", 0, 1, 32767, 151853, 184620, -1)).hexdigest()
        if f"IDS_SHA256 {expected_ids}" not in run.stdout:
            raise RuntimeError("independent canonical-ID SHA-256 check failed")
        print(run.stdout, end="")
        results.append({"header": str(header.relative_to(ROOT)), "headerSha256": sha(header),
                        "patched": patched, "compiler": command,
                        "status": "pass", "stdout": run.stdout})

    # Exercise the real CLI/parser/artifact writer against the same clearly
    # fake model. Files are synthetic, not owner audio or production evidence.
    binary = tmp / "stub-cli"
    command = ["g++", "-std=c++17", "-O1", "-Wall", "-Wextra", "-Werror",
               "-DSERVICEROAD_YUE2_BOUNDED_PREFILL=1", "-I"+str(tmp/"include"),
               "-I"+str(SEMANTIC), "-I"+str(HERE),
               str(SEMANTIC/"source_developed_sections.cpp"),
               str(SEMANTIC/"source_developed_main.cpp"), str(tmp/"native_protocol.cpp"),
               str(HERE/"stub_model.cpp"), "-o", str(binary)]
    subprocess.run(command, check=True, text=True, capture_output=True)
    fixture = tmp / "synthetic-input"
    fixture.mkdir()
    (fixture/"style.txt").write_text("Synthetic instrumental example, no artist material.")
    (fixture/"opening.txt").write_text("Sparse synthetic opening.")
    (fixture/"build.txt").write_text("Synthetic relative increase; no BPM claim.")
    (fixture/"release.txt").write_text("Synthetic release.")
    (fixture/"evidence.txt").write_text('Synthetic observation with a "quote" and\na newline.')
    (fixture/"uncertainty.txt").write_text("No measured beat, onset map, or meter.")
    (fixture/"semantic.i32").write_bytes(struct.pack("<12637i", *range(12637)))
    (fixture/"fake-model.bin").write_bytes(bytes(range(256))*5000)
    (fixture/"fake-tokenizer.bin").write_bytes(b"TEST DOUBLE, NOT TOKENIZER WEIGHTS")
    manifest = fixture / "request.txt"
    h = "a"*64
    manifest_text = f'''SERVICEROAD_SOURCE_DEVELOPED_V1
style "style.txt"
primary "synthetic-primary" {h} 48000 {12637*1920} {12637*960} 0 {12637*960} {h} {h} {sha(fixture/"semantic.i32")} "semantic.i32"
reference "synthetic-reference" {h} 44100 396900 {h}
models {sha(fixture/"fake-model.bin")} {sha(fixture/"fake-tokenizer.bin")} {"b"*40}
sampling 42 1.01 1024 1.0 0.95 100 1.2 50
observations 3
observation "a" 0 132300 "evidence.txt" "uncertainty.txt"
observation "b" 132300 264600 "evidence.txt" "uncertainty.txt"
observation "c" 264600 396900 "evidence.txt" "uncertainty.txt"
sections 3
section "opening" 10 60 "opening.txt" 1 "a"
section "build" 10 80 "build.txt" 1 "b"
section "release" 10 40 "release.txt" 1 "c"
end
'''
    manifest.write_text(manifest_text)
    def cli(out, *extra, model=None, device=True):
        return subprocess.run([str(binary),str(manifest),str(fixture/"fake-tokenizer.bin"),
                               str(model or fixture/"fake-model.bin"),str(out),
                               *( ["--device","cuda"] if device else [] ),*extra],
                              text=True,capture_output=True)
    preflight_out=tmp/"preflight-only"
    r=cli(preflight_out,"--preflight-only",model=tmp/"nonexistent-model")
    if r.returncode or (preflight_out/"receipt.json").exists():
        raise RuntimeError("CLI preflight unexpectedly needed/sampled model: "+r.stderr)
    run_out=tmp/"new-codes"
    r=cli(run_out)
    if r.returncode:
        raise RuntimeError(r.stderr)
    receipt=json.loads((run_out/"receipt.json").read_text())
    assert receipt["newOnlyCodeCount"]==180 and receipt["sourceCodesInOutput"]==0
    assert receipt["newOnlyCodesSha256"]==sha(run_out/"new-only.i32")
    assert receipt["manifestSha256"]==sha(manifest)
    assert (run_out/"new-only.i32").stat().st_size==180*4
    for i in range(3):
        stem=f"section-{i:04}"
        record=json.loads((run_out/f"{stem}.receipt.json").read_text())
        assert record["semanticCheckpointSha256"]==sha(fixture/"fake-model.bin")
        assert record["positivePrefixIdsSha256"]==sha(run_out/f"{stem}.positive-prefix.i32")
        assert record["newRawCodesSha256"]==sha(run_out/f"{stem}.new-only.i32")
        assert record["observations"][0]["evidenceExcerpt"]==(fixture/"evidence.txt").read_text()
        positive=struct.unpack("<"+"i"*((run_out/f"{stem}.positive-prefix.i32").stat().st_size//4),
                               (run_out/f"{stem}.positive-prefix.i32").read_bytes())
        start=record["positiveTextPrefixTokens"]
        assert positive[start:start+12637]==tuple(151853+x for x in range(12637))
    repeat_out=tmp/"repeat"
    assert cli(repeat_out).returncode==0
    assert (repeat_out/"new-only.i32").read_bytes()==(run_out/"new-only.i32").read_bytes()
    assert cli(run_out).returncode!=0 # Never overwrite accepted/retained work.
    assert cli(tmp/"missing-explicit-device",device=False).returncode!=0
    assert cli(tmp/"no-cpu-fallback","--device","cpu").returncode!=0
    assert cli(tmp/"unbounded-threads","--threads","65").returncode!=0
    manifest.write_text(manifest_text.replace('10 40 "release.txt"','10 24000 "release.txt"'))
    blocked=tmp/"future-overflow"
    r=cli(blocked,"--preflight-only")
    assert r.returncode!=0 and "future section" in r.stderr and not blocked.exists()
    manifest.write_text(manifest_text.replace('style "style.txt"','style "../outside.txt"'))
    (tmp/"outside.txt").write_text("Not authorized by this manifest directory.")
    r=cli(tmp/"traversal","--preflight-only")
    assert r.returncode!=0 and "escapes" in r.stderr
    results.append({"status":"pass","test":"synthetic CLI manifest/preflight/generation/artifact roundtrip",
                    "neuralInference":False,"modelDouble":True,"tokenizerDouble":True,
                    "sameSeedNewCodeHash":receipt["newOnlyCodesSha256"],
                    "newCodeCount":receipt["newOnlyCodeCount"]})
    print("PASS synthetic CLI: preflight without model, new-only artifact/receipt hashes, full source prefix, same-seed repeat, overflow and overwrite/path guards")

    # Separately compile the production adapter AND CLI against the actual
    # tokenizer header, not its synthetic replacement. This is syntax only.
    actual_include=SEMANTIC.parent/"upstream/include"
    actual_command=["g++","-std=c++17","-Wall","-Wextra","-Werror",
                    "-I"+str(actual_include),"-I"+str(SEMANTIC),"-fsyntax-only",
                    str(SEMANTIC/"source_developed_sections.cpp"),str(SEMANTIC/"source_developed_main.cpp")]
    subprocess.run(actual_command,check=True,text=True,capture_output=True)
    results.append({"status":"pass","test":"actual pinned tokenizer/model headers syntax check",
                    "command":actual_command,"productionLinkage":False,
                    "tokenizerHeaderSha256":sha(actual_include/"yue2/tokenizer.h")})
    print("PASS production adapter + CLI syntax against actual pinned public headers; no production linkage")

receipt = {"status": "offline_stub_checks_passed", "neuralInference": False,
           "productionLinkage": False, "gpuQualification": False,
           "sanitizers": {"address": True, "undefinedBehavior": True,
                          "leak": False, "leakUnavailableReason": "LSan cannot run under ptrace in this workspace"},
           "pinnedInputs": expected,
           "nativeProtocolSliceSha256": hashlib.sha256(protocol.encode()).hexdigest(),
           "results": results}
(OUT / "OFFLINE_TEST_RECEIPT.json").write_text(json.dumps(receipt, indent=2) + "\n")
