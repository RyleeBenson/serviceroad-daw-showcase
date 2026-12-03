import copy
import fnmatch
import json
from pathlib import Path
import tempfile
import unittest
import render as plan
from verify_readback import verify

SONG = '11111111-1111-4111-8111-111111111111'
REQUEST = '22222222-2222-4222-8222-222222222222'
PREFIX = SONG + '/' + REQUEST
SHA = 'a' * 64
WORKER = {'id': plan.WORKER.lower(), 'name': 'id-sr-transcription-t4', 'location': 'westus3',
          'tenantId': plan.TENANT, 'principalId': 'd32e43cf-5731-4b67-b32f-0ab89fb3bb5d',
          'clientId': '10eb8cc4-577b-49ea-a89e-823183d3122a'}


def path_allowed(name, patterns):
    # Documents this manifest's masks only; not an Azure ABAC evaluator.
    return any(fnmatch.fnmatchcase(name, pattern) for pattern in patterns)


def readbacks(manifest):
    definitions = [{'id': d['id'], **copy.deepcopy(d['request'])} for d in manifest['roleDefinitions']]
    assignments = [{'id': a['id'], **copy.deepcopy(a['request'])} for a in manifest['roleAssignments']]
    for expected, actual in zip(manifest['roleAssignments'], assignments):
        actual['properties']['scope'] = expected['scope']
    return definitions, assignments


class AccessPlanTests(unittest.TestCase):
    def test_exact_counts_and_scopes(self):
        m = plan.build(WORKER)
        self.assertEqual(len(m['roleDefinitions']), 4)
        self.assertEqual(len(m['roleAssignments']), 6)
        self.assertEqual({a['scope'] for a in m['roleAssignments']}, {plan.JOB, plan.CONTAINER, plan.REGISTRY})
        self.assertEqual(m['roleAssignments'][-1]['key'], 'runtime-operate-job')

    def test_identity_required_for_worker_mutations(self):
        m = plan.build()
        unresolved = [a for a in m['roleAssignments'] if a['requiresWorkerReadback']]
        self.assertEqual(len(unresolved), 3)
        self.assertTrue(all(a['id'] is None and a['request']['properties']['principalId'] is None for a in unresolved))
        with tempfile.TemporaryDirectory() as d:
            plan.write(Path(d), m)
            commands = (Path(d) / 'apply.commands.sh.txt').read_text()
            self.assertEqual(commands.count('# BLOCKED'), 3)
            self.assertNotIn('https://management.azure.comNone', commands)
            self.assertEqual(len(list((Path(d) / 'requests').glob('assignment-*.json'))), 3)

    def test_bad_identity_fails(self):
        for field, value in [('id', plan.JOB), ('tenantId', 'other'), ('principalId', plan.RUNTIME),
                             ('clientId', 'not-a-uuid'), ('name', 'wrong'), ('location', 'eastus')]:
            with self.subTest(field=field), self.assertRaises((AssertionError, ValueError)):
                plan.build({**WORKER, field: value})

    def test_definitions_no_wildcards_or_hidden_privileges(self):
        defs = {d['key']: d['request']['properties'] for d in plan.build(WORKER)['roleDefinitions']}
        for d in defs.values():
            p = d['permissions'][0]
            self.assertEqual(p['notActions'], [])
            self.assertEqual(p['notDataActions'], [])
            self.assertFalse(any('*' in op for op in p['actions'] + p['dataActions']))
        self.assertEqual(defs['blob-read']['permissions'][0]['dataActions'], [plan.READ])
        self.assertEqual(defs['evidence-create']['permissions'][0]['dataActions'], [plan.ADD])
        self.assertEqual(defs['runtime-job']['permissions'][0]['actions'], plan.JOB_RUNTIME)
        self.assertEqual(defs['deploy-job-read']['permissions'][0]['actions'], plan.JOB_READ)
        self.assertNotIn('Microsoft.App/jobs/stop/action', plan.JOB_RUNTIME)

    def test_each_blob_read_assignment_explicitly_denies_list(self):
        for a in plan.build(WORKER)['roleAssignments']:
            p = a['request']['properties']
            if a['key'] in ('worker-read-prepared-dispatch-evidence', 'deploy-read-admission'):
                self.assertEqual(p['conditionVersion'], '2.0')
                self.assertTrue(p['condition'].startswith(f"(!(ActionMatches{{'{plan.READ}'}} AND SubOperationMatches{{'Blob.List'}}))\nAND\n"))

    def test_worker_paths_positive(self):
        self.assertTrue(path_allowed('transcription-inputs/' + PREFIX + '/prepared-' + SHA + '.wav', plan.WORKER_READ))
        for leaf in ('manifest.json', 'cancel_requested.json'):
            self.assertTrue(path_allowed('transcription-dispatch/' + PREFIX + '/' + leaf, plan.WORKER_READ))
        for leaf in ('worker_started.json', 'raw_response.json', 'terminal.json', 'runtime_' + SHA + '.json'):
            name = 'transcription-job-evidence/' + PREFIX + '/' + leaf
            self.assertTrue(path_allowed(name, plan.WORKER_READ))
            self.assertTrue(path_allowed(name, plan.EVIDENCE))

    def test_worker_paths_negative(self):
        denied = [plan.ADMISSION, 'originals/' + SHA + '.wav',
                  'transcription-inputs/' + PREFIX + '/crop-' + SHA + '.wav',
                  'transcription-inputs/' + PREFIX + '/prepared-' + SHA[:-1] + '.wav',
                  'transcription-provider-evidence/' + PREFIX + '/completed.json',
                  'transcription-dispatch/' + PREFIX + '/dispatch_ack.json',
                  'transcription-dispatch/' + PREFIX + '/dispatch_armed.json',
                  'transcription-job-evidence/' + PREFIX + '/other.json',
                  'Transcription-job-evidence/' + PREFIX + '/terminal.json',
                  'transcription-job-evidence/' + PREFIX + '/nested/terminal.json']
        for path in denied:
            with self.subTest(path=path):
                self.assertFalse(path_allowed(path, plan.WORKER_READ))
                self.assertFalse(path_allowed(path, plan.EVIDENCE))

    def test_worker_cannot_write_inputs_or_dispatch(self):
        for path in ['transcription-inputs/' + PREFIX + '/prepared-' + SHA + '.wav',
                     'transcription-dispatch/' + PREFIX + '/manifest.json',
                     'transcription-dispatch/' + PREFIX + '/cancel_requested.json', plan.ADMISSION]:
            self.assertFalse(path_allowed(path, plan.EVIDENCE))

    def test_deploy_admission_exact_only(self):
        a = next(x for x in plan.build(WORKER)['roleAssignments'] if x['key'] == 'deploy-read-admission')
        cond = a['request']['properties']['condition']
        self.assertIn("StringEquals 'transcription-dispatch/admission.json'", cond)
        self.assertNotIn('StringLike', cond)

    def test_registry_pull_exact_readonly_role(self):
        a = next(x for x in plan.build(WORKER)['roleAssignments'] if x['key'] == 'worker-registry-pull')
        self.assertEqual(a['scope'], plan.REGISTRY)
        self.assertEqual(a['request']['properties']['roleDefinitionId'], plan.ACRPULL)
        self.assertNotIn('condition', a['request']['properties'])

    def test_stable_and_changed_ids(self):
        self.assertEqual(plan.build(WORKER), plan.build(copy.deepcopy(WORKER)))
        changed = plan.build({**WORKER, 'principalId': '33333333-3333-4333-8333-333333333333'})
        self.assertNotEqual(plan.build(WORKER)['roleAssignments'][0]['id'], changed['roleAssignments'][0]['id'])
        self.assertEqual(plan.build(WORKER)['roleDefinitions'], changed['roleDefinitions'])

    def test_readback_positive(self):
        m = plan.build(WORKER)
        self.assertTrue(verify(m, *readbacks(m)))

    def test_readback_accepts_global_acrpull_id(self):
        m = plan.build(WORKER)
        d, a = readbacks(m)
        a[2]['properties']['roleDefinitionId'] = '/providers/Microsoft.Authorization/roleDefinitions/7f951dda-4ed3-4680-a7ca-43fe172d538d'
        self.assertTrue(verify(m, d, a))

    def test_readback_rejects_other_registry_role_ids(self):
        m = plan.build(WORKER)
        wrong_guid = '7f951dda-4ed3-4680-a7ca-43fe172d538e'
        wrong_subscription = '33333333-3333-4333-8333-333333333333'
        for role_id in [
                '/providers/Microsoft.Authorization/roleDefinitions/' + wrong_guid,
                plan.BASE + '/providers/Microsoft.Authorization/roleDefinitions/' + wrong_guid,
                plan.ACRPULL.replace(plan.SUB, wrong_subscription),
                '7f951dda-4ed3-4680-a7ca-43fe172d538d']:
            d, a = readbacks(m)
            a[2]['properties']['roleDefinitionId'] = role_id
            with self.subTest(role_id=role_id), self.assertRaisesRegex(AssertionError, 'worker-registry-pull/roleDefinitionId'):
                verify(m, d, a)

    def test_readback_keeps_custom_role_id_qualification_exact(self):
        m = plan.build(WORKER)
        d, a = readbacks(m)
        a[0]['properties']['roleDefinitionId'] = a[0]['properties']['roleDefinitionId'].removeprefix(plan.BASE)
        with self.assertRaisesRegex(AssertionError, 'worker-read-prepared-dispatch-evidence/roleDefinitionId'):
            verify(m, d, a)

    def test_readback_global_acrpull_preserves_assignment_checks(self):
        m = plan.build(WORKER)
        for key, value in [('scope', plan.CPU_RG), ('principalId', plan.RUNTIME),
                           ('principalType', 'User'), ('condition', 'true'), ('conditionVersion', '2.0'),
                           ('delegatedManagedIdentityResourceId', plan.WORKER)]:
            d, a = readbacks(m)
            a[2]['properties']['roleDefinitionId'] = '/providers/Microsoft.Authorization/roleDefinitions/7f951dda-4ed3-4680-a7ca-43fe172d538d'
            a[2]['properties'][key] = value
            with self.subTest(key=key), self.assertRaises(AssertionError):
                verify(m, d, a)

    def test_readback_rejects_condition_scope_principal_drift(self):
        m = plan.build(WORKER)
        for key, value in [('condition', None), ('conditionVersion', '1.0'), ('scope', plan.ACCOUNT),
                           ('principalId', plan.RUNTIME), ('delegatedManagedIdentityResourceId', plan.WORKER)]:
            d, a = readbacks(m)
            a[0]['properties'][key] = value
            with self.subTest(key=key), self.assertRaises(AssertionError):
                verify(m, d, a)

    def test_readback_rejects_role_expansion_and_duplicates(self):
        m = plan.build(WORKER)
        d, a = readbacks(m)
        d[0]['properties']['permissions'][0]['dataActions'].append(plan.BLOB + 'write')
        with self.assertRaises(AssertionError):
            verify(m, d, a)
        d, a = readbacks(m)
        a[-1] = a[0]
        with self.assertRaises(AssertionError):
            verify(m, d, a)


if __name__ == '__main__':
    unittest.main()
