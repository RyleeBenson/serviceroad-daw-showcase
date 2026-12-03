"""Synthetic package-contract tests; no model inference, GPU or Azure calls."""
import importlib.util,json,pathlib,struct,tempfile,unittest
from unittest.mock import patch
HERE=pathlib.Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('package_check',HERE/'package_check.py')
pc=importlib.util.module_from_spec(spec);spec.loader.exec_module(pc)

class PackageTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.base=pathlib.Path(self.temp.name);self.root=self.base/'runtime';self.root.mkdir()
        self.models=self.base/'waveform/models';self.models.mkdir(parents=True)
        for n in pc.HOST_FILES:
            p=self.root/n;p.parent.mkdir(parents=True,exist_ok=True);p.write_text('# synthetic '+n+'\n')
        (self.models/'synthetic.gguf').write_bytes(b'not real model weights')
        (self.models.parent/'runner.py').write_bytes(b'# synthetic accepted runner')
        self.runner_sha=pc.identity(self.models.parent/'runner.py')['sha256']
        (self.models.parent/'bin').mkdir();(self.models.parent/'bin/yue2-waveform').write_bytes(b'synthetic old engine')
        self.engine_sha=pc.identity(self.models.parent/'bin/yue2-waveform')['sha256']
        (self.root/'models-manifest.json').write_text(json.dumps({'files':{'synthetic.gguf':pc.identity(self.models/'synthetic.gguf')}}))
        (self.root/'package_check.py').write_text('# synthetic checker')
        (self.root/'effective-source-pins.json').write_text('{}')
        (self.root/'bin').mkdir()
        (self.root/'bin/CMakeCache.txt').write_text('BUILD_SHARED_LIBS:BOOL=OFF\nSERVICEROAD_CUDA:BOOL=ON\nGGML_CUDA:BOOL=ON\nCMAKE_CUDA_ARCHITECTURES:STRING=75-real\n')
        for n in ('source-developed-sections','srd-new-audio-stages'):(self.root/'bin'/n).write_bytes(b'\x7fELFsynthetic')
        self.inputs={'nativeSourceCommit':pc.ENGINE_COMMIT,
          'hostFiles':{n:pc.identity(self.root/n) for n in pc.HOST_FILES},
          'packageFiles':{n:pc.identity(self.root/n) for n in ('package_check.py','models-manifest.json','effective-source-pins.json')},
          'acceptedWaveformFiles':{'runner.py':pc.identity(self.models.parent/'runner.py')}}
        (self.root/'package-inputs.json').write_text(json.dumps(self.inputs))
        (self.root/'build-context.json').write_text(json.dumps({'nativeSourceCommit':pc.ENGINE_COMMIT}))
    def run_check(self,write=False):
        versions={'azure-identity':'1.26.0','azure-core':'1.41.0','requests':'2.34.2','numpy':'2.2.6'}
        with patch.object(pc,'RUNNER_SHA',self.runner_sha),patch.object(pc,'INHERITED_ENGINE_SHA',self.engine_sha),patch.object(pc,'elf_needed',return_value=['libc.so.6']),patch.object(pc.importlib.metadata,'version',side_effect=lambda n:versions[n]):
            return pc.check(self.root,self.models,write)
    def test_complete_static_manifest_not_self_referential(self):
        result=self.run_check(True);manifest=json.loads((self.root/'host-manifest.json').read_text())
        self.assertEqual(len(manifest['files']),8)
        self.assertNotIn('imageDigest',manifest);self.assertNotIn('templateSha256',manifest)
        self.assertFalse(result['modelsLoaded']);self.assertFalse(result['cudaDeviceExecutionQualified'])
    def test_no_overwrite(self):
        self.run_check(True)
        with self.assertRaises(FileExistsError):self.run_check(True)
    def test_changed_host_refused(self):
        (self.root/pc.HOST_FILES[0]).write_text('changed')
        with self.assertRaisesRegex(ValueError,'host source changed'):self.run_check()
    def test_changed_model_refused(self):
        (self.models/'synthetic.gguf').write_text('changed')
        with self.assertRaisesRegex(ValueError,'inherited model changed'):self.run_check()
    def test_shared_ggml_refused(self):
        (self.root/'bin/CMakeCache.txt').write_text('BUILD_SHARED_LIBS:BOOL=ON')
        with self.assertRaisesRegex(ValueError,'compiled option'):self.run_check()
    def test_invalid_elf_refused(self):
        with self.assertRaisesRegex(ValueError,'ELF'):pc.elf_needed(self.root/'bin/source-developed-sections')
    def test_dependency_parser_without_loading(self):
        raw=bytearray(512);raw[:6]=b'\x7fELF\x02\x01';struct.pack_into('<H',raw,18,62)
        struct.pack_into('<Q',raw,32,64);struct.pack_into('<HH',raw,54,56,2)
        struct.pack_into('<IIQQQQQQ',raw,64,1,5,0,0x400000,0,512,512,4096)
        struct.pack_into('<IIQQQQQQ',raw,120,2,6,192,0x4000c0,0,64,64,8)
        struct.pack_into('<QQQQQQQQ',raw,192,1,0,5,0x400140,10,10,0,0)
        raw[320:330]=b'libc.so.6\0'
        p=self.root/'synthetic.elf';p.write_bytes(raw)
        self.assertEqual(pc.elf_needed(p),['libc.so.6'])
    def test_symlink_engine_refused(self):
        p=self.root/'bin/srd-new-audio-stages';p.unlink();p.symlink_to('source-developed-sections')
        with self.assertRaisesRegex(ValueError,'regular immutable file'):self.run_check()

if __name__=='__main__':unittest.main()
