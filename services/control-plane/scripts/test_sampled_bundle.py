import importlib.util,io,pathlib,unittest,zipfile,tempfile
spec=importlib.util.spec_from_file_location('bundle',pathlib.Path(__file__).with_name('build-sampled-bundle.py'))
bundle=importlib.util.module_from_spec(spec);spec.loader.exec_module(bundle)
class BundleTests(unittest.TestCase):
 def archive(self,names):
  buffer=io.BytesIO()
  with zipfile.ZipFile(buffer,'w') as archive:
   for name in names:archive.writestr(name,b'x')
  buffer.seek(0);return zipfile.ZipFile(buffer)
 def test_safe_names(self):
  with self.archive(['Samples/a.wav','Programs/a.sfz']) as archive:self.assertEqual(bundle.validate_archive(archive),2)
 def test_traversal_absolute_and_backslash(self):
  for name in ['../a','/tmp/a','a/../../b','a\\b']:
   with self.archive([name]) as archive,self.assertRaises(ValueError):bundle.validate_archive(archive)
 def test_duplicate(self):
  with self.archive(['same','same']) as archive,self.assertRaises(ValueError):bundle.validate_archive(archive)
 def test_symlink(self):
  buffer=io.BytesIO();i=zipfile.ZipInfo('link');i.create_system=3;i.external_attr=0o120777<<16
  with zipfile.ZipFile(buffer,'w') as archive:archive.writestr(i,'outside')
  buffer.seek(0)
  with zipfile.ZipFile(buffer) as archive,self.assertRaises(ValueError):bundle.validate_archive(archive)
 def test_hash_mismatch_creates_no_output(self):
  with tempfile.TemporaryDirectory() as tmp:
   path=pathlib.Path(tmp)
   (path/next(iter(bundle.PACKS.values()))[0]).write_bytes(b'wrong')
   with self.assertRaises(ValueError):bundle.build(path,path/'out')
   self.assertFalse((path/'out').exists())
 def test_existing_output_never_replaced(self):
  with tempfile.TemporaryDirectory() as tmp:
   path=pathlib.Path(tmp);(path/'out').mkdir();(path/'out/retained').write_text('keep')
   with self.assertRaises(FileExistsError):bundle.build(path,path/'out')
   self.assertEqual((path/'out/retained').read_text(),'keep')
if __name__=='__main__':unittest.main()
