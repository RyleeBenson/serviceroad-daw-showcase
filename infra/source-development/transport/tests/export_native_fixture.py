#!/usr/bin/env python3
"""Export honest offline stub artifacts for a cross-language schema seam.

Not a real model run, not CUDA, not Azure, and NOT acceptable production model
identity. The C++ CLI hashes fake model files truthfully. Tests must inject those
explicit fake pins to test the otherwise-production JS result parser.
"""
import json
import pathlib
import sys
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parent))
from test_pipeline import PipelineTests
from test_transport import ROOT,jsonraw,sha

def main():
    target=pathlib.Path(sys.argv[1]) if len(sys.argv)>1 else ROOT/'transport/checks/native-fixture'
    target.mkdir(parents=True,exist_ok=False)
    PipelineTests.setUpClass();test=PipelineTests('test_end_to_end_checkpoint_before_sampling_final_receipt_last');test.setUp()
    try:
        fixture=test.fixture();result=test.execute(fixture)
        request,admission,native,models,model_ids=fixture
        for name in ('request.json','admission.json'):(target/name).write_bytes((test.root/name).read_bytes())
        for name in ('progression.json','conversion.json','listening.json'):(target/name).write_bytes((test.root/'inputs'/name).read_bytes())
        index=[]
        for url,data in test.session.blobs.items():
            key=url[len(test.store.base):];path=target/'blobs'/key;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(data)
            index.append({'blob':key,'path':str(path.relative_to(target)),'sha256':sha(data),'byteCount':len(data)})
        metadata={'testClass':'synthetic_native_cli_host_transport_integration','neuralInference':False,'actualCuda':False,'cloudReadOrWrite':False,
            'runtimeModelPinVerificationBypassedOnlyInHarness':True,'realCliVerifiesFakeModelHashes':True,'productionAcceptanceExpected':False,
            'jobId':request['jobId'],'nativeRequestSha256':sha(jsonraw(request)),'admissionSha256':sha(jsonraw(admission)),
            'fakeModelIdentities':{name:{'sha256':v[0],'byteCount':v[1]} for name,v in model_ids.items()},'hostResult':result,'blobs':index}
        (target/'fixture.json').write_text(json.dumps(metadata,sort_keys=True,indent=2)+'\n')
        print(target)
    finally:
        test.doCleanups();PipelineTests.tearDownClass()
if __name__=='__main__':main()
