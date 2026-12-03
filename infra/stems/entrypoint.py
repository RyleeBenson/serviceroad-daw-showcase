"""sr-stems-t4 job entrypoint: one execution splits one prepared WAV.

Env (set per execution by the control-plane worker, waveform-transport style):
  STEMS_REQUEST_BLOB    blob path of request.json {version, jobId, input:{path, sha256}, overlap}
  STEMS_REQUEST_SHA256  sha256 of that request.json
  STEMS_OUTPUT_PREFIX   blob prefix for outputs; receipt.json is written LAST
Static env on the job: STEMS_STORAGE_ACCOUNT, STEMS_STORAGE_CONTAINER, AZURE_CLIENT_ID.

Blob access uses the job's managed identity only. Every write is create-only,
so a replayed execution can never overwrite a finished result.
"""
import hashlib
import json
import os
import subprocess
import sys
import tempfile

from azure.core import MatchConditions
from azure.core.exceptions import ResourceExistsError
from azure.identity import ManagedIdentityCredential
from azure.storage.blob import BlobServiceClient


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def main():
    account, container = os.environ["STEMS_STORAGE_ACCOUNT"], os.environ["STEMS_STORAGE_CONTAINER"]
    request_blob, request_sha = os.environ["STEMS_REQUEST_BLOB"], os.environ["STEMS_REQUEST_SHA256"]
    prefix = os.environ["STEMS_OUTPUT_PREFIX"].rstrip("/")
    blobs = BlobServiceClient(f"https://{account}.blob.core.windows.net",
                              credential=ManagedIdentityCredential(client_id=os.environ["AZURE_CLIENT_ID"])).get_container_client(container)

    def put(name, data, content_type):
        try:
            blobs.upload_blob(f"{prefix}/{name}", data, overwrite=False, content_settings=None,
                              match_condition=MatchConditions.IfMissing)
        except ResourceExistsError:
            sys.exit(f"stems_output_exists: {prefix}/{name} already exists; this execution will not overwrite it.")

    raw = blobs.download_blob(request_blob).readall()
    if sha256_bytes(raw) != request_sha:
        sys.exit("stems_request_changed: request.json does not match its dispatched hash.")
    request = json.loads(raw)
    with tempfile.TemporaryDirectory(dir="/work") as work:
        source = os.path.join(work, "input.wav")
        data = blobs.download_blob(request["input"]["path"]).readall()
        if sha256_bytes(data) != request["input"]["sha256"]:
            sys.exit("stems_input_changed: the input WAV does not match the request.")
        with open(source, "wb") as handle:
            handle.write(data)
        out = os.path.join(work, "stems")
        subprocess.run([sys.executable, "/opt/stems/separate.py", "--input", source, "--out", out,
                        "--overlap", str(int(request.get("overlap", 2)))], check=True)
        with open(os.path.join(out, "receipt.json")) as handle:
            separation = json.load(handle)
        artifacts = {}
        for item in separation["outputs"]:
            with open(os.path.join(out, item["file"]), "rb") as handle:
                body = handle.read()
            put(f"{item['name']}.wav", body, "audio/wav")
            artifacts[item["name"]] = {"path": f"{prefix}/{item['name']}.wav", "byteCount": len(body), "sha256": sha256_bytes(body),
                                       "sampleRateHz": item["sampleRateHz"], "channels": item["channels"], "sampleCount": item["sampleCount"]}
        receipt = {"version": 1, "jobId": request["jobId"], "requestSha256": request_sha, "status": "succeeded",
                   "execution": os.environ.get("CONTAINER_APP_JOB_EXECUTION_NAME"), "separation": {k: v for k, v in separation.items() if k != "outputs"},
                   "artifacts": artifacts}
        put("receipt.json", json.dumps(receipt, indent=2).encode(), "application/json")
        print(json.dumps({"event": "stems_receipt_written", "jobId": request["jobId"]}))


if __name__ == "__main__":
    main()
