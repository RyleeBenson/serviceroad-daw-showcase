import importlib.util,pathlib,unittest
spec=importlib.util.spec_from_file_location('adapter',pathlib.Path(__file__).with_name('sfizz-render.py'));adapter=importlib.util.module_from_spec(spec);spec.loader.exec_module(adapter)
class Capacity(unittest.TestCase):
 def test_peak_is_observed_below_global_ceiling(self):
  self.assertEqual(adapter.observe_voice_capacity(60,42),60)
  self.assertEqual(adapter.observe_voice_capacity(0,60),60)
  self.assertEqual(adapter.observe_voice_capacity(255,0),255)
 def test_saturated_or_invalid_native_count_rejects(self):
  for value in [256,257,-1,True,1.5]:
   with self.assertRaises(ValueError):adapter.observe_voice_capacity(value,0)
if __name__=='__main__':unittest.main()
