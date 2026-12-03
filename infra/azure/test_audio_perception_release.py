import copy
import unittest
from audio_perception_release import configuration, wire, PINNED, IDENTITY, PREFIX
from test_execution_boundary import app_renderer, ENV

class ListenerReleaseTests(unittest.TestCase):
    def test_defaults_disabled_and_no_new_identity(self):
        manifest=app_renderer.render(ENV)
        self.assertEqual(configuration({})[PREFIX+'ENABLED'],'false')
        for container in manifest['properties']['template']['containers']:
            self.assertEqual(next(e['value'] for e in container['env'] if e['name']==PREFIX+'ENABLED'),'false')
    def test_exact_enabled_pilot_only_reaches_control_api(self):
        env=dict(ENV,**PINNED,CONTROL_AUDIO_PERCEPTION_ENABLED='true',CONTROL_AZURE_CLIENT_ID=IDENTITY,DEPLOY_MODE='update')
        manifest=app_renderer.render(env)
        for container in manifest['properties']['template']['containers']:
            fields={e['name']:e['value'] for e in container['env']}
            self.assertEqual(fields[PREFIX+'ENABLED'],'true' if container['name']=='control-api' else 'false')
            self.assertEqual(fields[PREFIX+'PILOT_POLICY'],PINNED[PREFIX+'PILOT_POLICY'])
    def test_retarget_bootstrap_bad_identity_or_missing_policy_rejected(self):
        base=dict(PINNED,CONTROL_AUDIO_PERCEPTION_ENABLED='true',CONTROL_AZURE_CLIENT_ID=IDENTITY,DEPLOY_MODE='update')
        for field,value in [(PREFIX+'ENDPOINT','https://evil.invalid/'),(PREFIX+'DEPLOYMENT','other'),(PREFIX+'MODEL_VERSION','other'),(PREFIX+'PILOT_POLICY',''),('CONTROL_AZURE_CLIENT_ID','11111111-1111-1111-1111-111111111111'),('DEPLOY_MODE','bootstrap'),(PREFIX+'ENABLED','yes')]:
            with self.subTest(field=field),self.assertRaises(ValueError):configuration(dict(base,**{field:value}))
    def test_all_secondary_workers_disabled(self):
        template={'containers':[{'name':name,'env':[]} for name in ['control-api','control-worker','sampled-worker','waveform-worker']]}
        wire(template,dict(PINNED,CONTROL_AUDIO_PERCEPTION_ENABLED='true'))
        self.assertEqual([next(e['value'] for e in c['env'] if e['name']==PREFIX+'ENABLED') for c in template['containers']],['true','false','false','false'])
