"""Offline qualified-origin/provenance receipt tests; no cloud calls."""
import copy
import unittest
from test_execution_boundary import fixture, module, TARGET
writer = module('write-runtime-receipt')


class RuntimeReceiptTests(unittest.TestCase):
    def setUp(self):
        self.app, self.revisions, self.wanted, self.replicas = fixture()
        self.app['properties']['configuration']['ingress']['fqdn'] = TARGET['CONTROL_APP_NAME'] + '.unit.westus3.azurecontainerapps.io'
        self.env = {'GITHUB_REPOSITORY':'SelfMadeSE/ServiceRoadDAW','GITHUB_REF':'refs/heads/main','GITHUB_EVENT_NAME':'workflow_dispatch',
                    'GITHUB_WORKFLOW_REF':'SelfMadeSE/ServiceRoadDAW/.github/workflows/deploy-azure.yml@refs/heads/main',
                    'GITHUB_ACTOR':'SelfMadeSE','GITHUB_ACTOR_ID':'273175456','GITHUB_TRIGGERING_ACTOR':'SelfMadeSE',
                    'DEPLOY_MODE':'bootstrap','RELEASE_COMMIT':'a'*40,'GITHUB_SHA':'a'*40,'GITHUB_RUN_ID':'123','GITHUB_RUN_ATTEMPT':'2'}

    def receipt(self):
        return writer.receipt(self.app,self.revisions,self.wanted,self.replicas,self.env)

    def test_exact_noncredential_receipt(self):
        result=self.receipt()
        self.assertEqual(set(result), {'schemaVersion','armQualified','repository','sourceCommit','githubRunId','githubRunAttempt','appResourceId','readyRevision','azureOrigin','publicOrigin','accessIssuer','accessAudience','providerDispatchEnabled','composerDispatchEnabled','performanceDispatchEnabled','transcriptionDispatchEnabled','transcriptionConfiguration','audioPerceptionEnabled','audioPerceptionConfiguration','arrangementRenderEnabled','audioPerceptionWorkerEnabled','audioPerceptionPolicyMode','performanceWorkerConfiguration'})
        self.assertEqual(result['azureOrigin'],'https://'+self.app['properties']['configuration']['ingress']['fqdn'])
        self.assertFalse(result['audioPerceptionWorkerEnabled'])
        self.assertEqual(result['audioPerceptionPolicyMode'], 'pilot')
        self.assertEqual(result['performanceWorkerConfiguration'], {'mode': 'disabled', 'container': 'control-worker', 'additionalContainers': 0, 'globalSingleFlightLease': 'service-road-sampled-performer', 'applicationReadiness': 'requires_authenticated_live_readback', 'sourceQualification': 'requires_actual_source_audition_receipt'})
        self.assertFalse(result['arrangementRenderEnabled'])
        self.assertFalse(result['providerDispatchEnabled'])
        self.assertFalse(result['composerDispatchEnabled'])
        self.assertFalse(result['transcriptionDispatchEnabled'])
        self.assertEqual(result['transcriptionConfiguration']['transport'], 'http')
        self.assertIsNone(result['transcriptionConfiguration']['jobResourceId'])
        self.assertNotIn('jobTemplate', result['transcriptionConfiguration'])
        self.assertEqual(result['githubRunId'],123)
        self.assertEqual(result['githubRunAttempt'],2)
        self.assertNotIn('owner@example.test',str(result))

    def test_missing_wrong_or_injected_hostname_and_wrong_resource_are_rejected(self):
        for value in [None,'https://unsafe.invalid','different.unit.westus3.azurecontainerapps.io','ca-serviceroad-control-api.unit.eastus.azurecontainerapps.io','ca-serviceroad-control-api.unit.westus3.azurecontainerapps.io/extra','ca-serviceroad-control-api.unit.westus3.azurecontainerapps.io.attacker.invalid']:
            with self.subTest(value=value):
                self.app['properties']['configuration']['ingress']['fqdn']=value
                with self.assertRaises(ValueError):self.receipt()
        self.setUp();self.app['id']=self.app['id'].replace('<resource-group>','other-group')
        with self.assertRaises(ValueError):self.receipt()

    def test_failed_arm_state_never_produces_a_receipt(self):
        self.revisions[0]['properties']['template']['initContainers']=[{'name':'unexpected','image':'unexpected'}]
        with self.assertRaises(ValueError):self.receipt()
        self.setUp();self.app['properties']['latestReadyRevisionName']='not-ready'
        with self.assertRaises(ValueError):self.receipt()

    def test_healthy_running_at_max_can_emit_a_receipt(self):
        self.revisions[0]['properties']['runningState'] = 'RunningAtMaxScale'
        self.assertTrue(self.receipt()['armQualified'])

    def test_at_max_unready_or_inconsistent_replicas_never_produce_a_receipt(self):
        for case in ('unready', 'not-started', 'not-running', 'wrong-count', 'wrong-max', 'no-replicas'):
            with self.subTest(case=case):
                self.setUp()
                revision = self.revisions[0]
                revision['properties']['runningState'] = 'RunningAtMaxScale'
                containers = self.replicas[revision['name']][0]['properties']['containers']
                if case == 'unready': containers[0]['ready'] = False
                elif case == 'not-started': containers[1]['started'] = False
                elif case == 'not-running': containers[1]['runningState'] = 'Waiting'
                elif case == 'wrong-count': revision['properties']['replicas'] = 2
                elif case == 'wrong-max': revision['properties']['template']['scale']['maxReplicas'] = 2
                elif case == 'no-replicas': self.replicas[revision['name']] = []
                with self.assertRaises(ValueError): self.receipt()

    def test_commit_run_owner_and_claims_only_mode_are_rejected(self):
        for field,value in [('GITHUB_SHA','b'*40),('GITHUB_RUN_ID','0'),('GITHUB_RUN_ATTEMPT','invalid'),('GITHUB_ACTOR','other'),('DEPLOY_MODE','qualify-oidc'),('GITHUB_WORKFLOW_REF','other'),('GITHUB_EVENT_NAME','push')]:
            with self.subTest(field=field):
                original=self.env[field];self.env[field]=value
                with self.assertRaises(ValueError):self.receipt()
                self.env[field]=original

    def test_composer_only_receipt_never_claims_renderer_enabled(self):
        self.env['DEPLOY_MODE'] = 'update'
        for template in [self.app['properties']['template'], self.revisions[0]['properties']['template'], self.wanted['properties']['template']]:
            for container in template['containers']:
                next(item for item in container['env'] if item['name'] == 'CONTROL_COMPOSER_DISPATCH_ENABLED')['value'] = 'true'
        receipt = self.receipt()
        self.assertTrue(receipt['composerDispatchEnabled'])
        self.assertFalse(receipt['providerDispatchEnabled'])

    def test_arrangement_enablement_receipt_is_configuration_not_runtime_readiness(self):
        self.env['DEPLOY_MODE'] = 'update'
        for template in [self.app['properties']['template'], self.revisions[0]['properties']['template'], self.wanted['properties']['template']]:
            for container in template['containers']:
                next(item for item in container['env'] if item['name'] == 'CONTROL_ARRANGEMENT_RENDER_ENABLED')['value'] = 'true'
        result = self.receipt()
        self.assertTrue(result['arrangementRenderEnabled'])
        self.assertFalse(result['providerDispatchEnabled'])
        self.assertFalse(result['composerDispatchEnabled'])
        self.assertNotIn('arrangementRenderReady', result)
        # Even a matching desired template cannot bless mismatched API/worker flags.
        for template in [self.app['properties']['template'], self.revisions[0]['properties']['template'], self.wanted['properties']['template']]:
            next(item for item in template['containers'][1]['env'] if item['name'] == 'CONTROL_ARRANGEMENT_RENDER_ENABLED')['value'] = 'false'
        with self.assertRaisesRegex(ValueError, 'enablement must agree'):
            self.receipt()

    def test_later_enabled_release_is_recorded_truthfully(self):
        self.env['DEPLOY_MODE']='update'
        for template in [self.app['properties']['template'],self.revisions[0]['properties']['template'],self.wanted['properties']['template']]:
            for container in template['containers']:
                next(e for e in container['env'] if e['name']=='CONTROL_PROVIDER_DISPATCH_ENABLED')['value']='true'
        self.assertTrue(self.receipt()['providerDispatchEnabled'])

    def test_sampled_plus_composer_receipt_keeps_dispatch_families_separate(self):
        self.env['DEPLOY_MODE']='update'
        for template in [self.app['properties']['template'],self.revisions[0]['properties']['template'],self.wanted['properties']['template']]:
            for container in template['containers']:
                next(e for e in container['env'] if e['name']=='CONTROL_COMPOSER_DISPATCH_ENABLED')['value']='true'
                next(e for e in container['env'] if e['name']=='CONTROL_PERFORMANCE_DISPATCH_ENABLED')['value']='true'
                next(e for e in container['env'] if e['name']=='CONTROL_PERFORMANCE_WORKER_MODE')['value']='supervised_single_flight_v1'
        result=self.receipt();self.assertTrue(result['composerDispatchEnabled']);self.assertTrue(result['performanceDispatchEnabled']);self.assertFalse(result['providerDispatchEnabled'])
        self.assertEqual(result['performanceWorkerConfiguration']['mode'], 'supervised_single_flight_v1')
        self.assertEqual(result['performanceWorkerConfiguration']['additionalContainers'], 0)
        for template in [self.app['properties']['template'], self.revisions[0]['properties']['template'], self.wanted['properties']['template']]:
            sampled=copy.deepcopy(template['containers'][1]);sampled['name']='sampled-worker';template['containers'].append(sampled)
        with self.assertRaisesRegex(ValueError, 'only reviewed CPU execution containers'):
            self.receipt()


if __name__=='__main__':unittest.main()
