#!/usr/bin/env python3
"""Render reviewed private-transcription IAM requests. Never calls Azure."""
import argparse
import hashlib
import json
from pathlib import Path
import uuid

SUB = 'a4211249-b721-479a-be91-2df04ba5dfe8'
TENANT = '3a90e527-7993-406a-b98f-bd6afd16e869'
BASE = '/subscriptions/' + SUB
JOB_RG = BASE + '/resourceGroups/<resource-group>'
DATA_RG = BASE + '/resourceGroups/<resource-group>'
CPU_RG = BASE + '/resourceGroups/<resource-group>'
JOB = JOB_RG + '/providers/Microsoft.App/jobs/sr-transcription-t4'
WORKER = JOB_RG + '/providers/Microsoft.ManagedIdentity/userAssignedIdentities/id-sr-transcription-t4'
ACCOUNT = DATA_RG + '/providers/Microsoft.Storage/storageAccounts/<storage-account>'
CONTAINER = ACCOUNT + '/blobServices/default/containers/service-road-assets'
REGISTRY = CPU_RG + '/providers/Microsoft.ContainerRegistry/registries/srdawcpua4211249wus3'
RUNTIME = 'c6d53a8b-2394-4a3c-9817-a6d9ff54f94e'
DEPLOY = '64bae792-6607-4cb3-846f-60b65f273f88'
BLOB = 'Microsoft.Storage/storageAccounts/blobServices/containers/blobs/'
READ = BLOB + 'read'
ADD = BLOB + 'add/action'
ACRPULL = BASE + '/providers/Microsoft.Authorization/roleDefinitions/7f951dda-4ed3-4680-a7ca-43fe172d538d'
UUID_MASK = '????????-????-????-????-????????????'
PAIR = UUID_MASK + '/' + UUID_MASK
HASH_MASK = '?' * 64
EVIDENCE = ['transcription-job-evidence/' + PAIR + '/' + leaf for leaf in
            ['worker_started.json', 'raw_response.json', 'terminal.json', 'runtime_' + HASH_MASK + '.json']]
WORKER_READ = ['transcription-inputs/' + PAIR + '/prepared-' + HASH_MASK + '.wav',
               'transcription-dispatch/' + PAIR + '/manifest.json',
               'transcription-dispatch/' + PAIR + '/cancel_requested.json', *EVIDENCE]
ADMISSION = 'transcription-dispatch/admission.json'
JOB_READ = ['Microsoft.App/jobs/read', 'Microsoft.App/jobs/executions/read', 'Microsoft.App/jobs/execution/read']
JOB_RUNTIME = [*JOB_READ, 'Microsoft.App/jobs/start/action', 'Microsoft.App/jobs/stop/execution/action']


def stable(kind, content):
    canonical = json.dumps(content, sort_keys=True, separators=(',', ':'))
    return str(uuid.uuid5(uuid.NAMESPACE_URL, 'https://serviceroad.ca/iam/transcription-private-v1/' + kind + '/' + canonical))


def condition(action, paths, exact=False):
    # Explicit Blob.List denial is essential: the normal path example alone allows List.
    guard = f"ActionMatches{{'{action}'}}"
    if action == READ:
        guard += " AND NOT SubOperationMatches{'Blob.List'}"
    comparison = ("StringEquals '" + paths[0] + "'") if exact else (
        'ForAnyOfAnyValues:StringLike {' + ', '.join("'" + p + "'" for p in paths) + '}')
    path_clause = f"""(
  !({guard})
  OR
  (
    @Resource[Microsoft.Storage/storageAccounts/blobServices/containers:name] StringEquals 'service-road-assets'
    AND
    @Resource[Microsoft.Storage/storageAccounts/blobServices/containers/blobs:path] {comparison}
  )
)"""
    if action == READ:
        return f"(!(ActionMatches{{'{READ}'}} AND SubOperationMatches{{'Blob.List'}}))\nAND\n" + path_clause
    return path_clause


def definition(key, name, scope, actions=(), data=()):
    props = {'roleName': name, 'description': 'Private transcription v1: ' + name + '; use only reviewed exact-resource conditioned assignments.',
             'type': 'CustomRole', 'assignableScopes': [scope],
             'permissions': [{'actions': list(actions), 'notActions': [], 'dataActions': list(data), 'notDataActions': []}]}
    rid = BASE + '/providers/Microsoft.Authorization/roleDefinitions/' + stable('role', props)
    return {'key': key, 'id': rid, 'request': {'properties': props}}


def build(worker=None):
    worker_principal = None
    if worker is not None:
        observed_id = worker.get('id', worker.get('resourceId', ''))
        assert observed_id.casefold() == WORKER.casefold(), 'Worker resource ID mismatch'
        if 'id' in worker and 'resourceId' in worker:
            assert worker['id'].casefold() == worker['resourceId'].casefold(), 'Conflicting worker resource IDs'
        assert worker.get('name') == 'id-sr-transcription-t4', 'Worker name mismatch'
        assert worker.get('tenantId') == TENANT, 'Worker tenant mismatch'
        assert worker.get('location') == 'westus3', 'Worker location mismatch'
        for field in ('clientId', 'principalId'):
            assert str(uuid.UUID(worker[field])) == worker[field], 'Invalid worker ' + field
        worker_principal = worker['principalId']
        assert worker_principal not in (RUNTIME, DEPLOY), 'Worker must be a distinct identity'
    definitions = [
        definition('blob-read', 'Service Road Transcription Blob Read v1', DATA_RG, data=[READ]),
        definition('evidence-create', 'Service Road Transcription Evidence Create v1', DATA_RG, data=[ADD]),
        definition('runtime-job', 'Service Road Transcription Exact Job Runtime v1', JOB_RG, actions=JOB_RUNTIME),
        definition('deploy-job-read', 'Service Road Transcription Exact Job Inspect v1', JOB_RG, actions=JOB_READ),
    ]
    roles = {d['key']: d['id'] for d in definitions}
    assignments = []
    def assign(key, principal, role, scope, cond=None):
        props = {'principalId': principal, 'principalType': 'ServicePrincipal', 'roleDefinitionId': role,
                 'description': 'Approved dedicated private transcription connection; ' + key}
        if cond:
            props.update(condition=cond, conditionVersion='2.0')
        assignments.append({'key': key, 'scope': scope,
                            'id': scope + '/providers/Microsoft.Authorization/roleAssignments/' + stable('assignment', props) if principal else None,
                            'request': {'properties': props}, 'requiresWorkerReadback': principal is None})
    assign('worker-read-prepared-dispatch-evidence', worker_principal, roles['blob-read'], CONTAINER, condition(READ, WORKER_READ))
    assign('worker-create-evidence', worker_principal, roles['evidence-create'], CONTAINER, condition(ADD, EVIDENCE))
    assign('worker-registry-pull', worker_principal, ACRPULL, REGISTRY)
    assign('deploy-read-admission', DEPLOY, roles['blob-read'], CONTAINER, condition(READ, [ADMISSION], exact=True))
    assign('deploy-inspect-job', DEPLOY, roles['deploy-job-read'], JOB)
    # Last in the list because Start authority must not precede complete job/identity qualification.
    assign('runtime-operate-job', RUNTIME, roles['runtime-job'], JOB)
    return {'schemaVersion': 1, 'status': 'prepared-not-applied', 'subscriptionId': SUB, 'tenantId': TENANT,
            'workerIdentityResourceId': WORKER, 'workerIdentity': worker, 'jobResourceId': JOB,
            'storageAccountResourceId': ACCOUNT, 'containerResourceId': CONTAINER, 'registryResourceId': REGISTRY,
            'imageRepository': 'service-road-transcription', 'registryMode': 'LegacyRegistryPermissions',
            'registryPermissionBoundary': 'Entire exact registry: AcrPull cannot be restricted to this repository in the current mode.',
            'roleDefinitions': definitions, 'roleAssignments': assignments,
            'blobPatternSemantics': 'Case-sensitive fixed-width StringLike masks. Azure ABAC does not enforce UUID/hex alphabets or per-attempt ownership. Worker code supplies those checks.',
            'evidenceWriteMode': 'Create-only add/action. Put Blob new block blobs; no write/overwrite, delete, list, tags or ACL permissions.',
            'noLiveClaims': ['No cloud mutation executed by this renderer.', 'No effective-access proof until complete inherited grants and principal-authenticated tests are verified.', 'No Private Link or WORM claim.']}


def write(output, manifest):
    output.mkdir(parents=True, exist_ok=True)
    requests = output / 'requests'
    requests.mkdir(exist_ok=True)
    def save(path, value):
        path.write_text(json.dumps(value, indent=2) + '\n')
    save(output / 'manifest.json', manifest)
    commands = ['# REVIEW ONLY. Not executed. Read README.md and commands.md before selecting any command.',
                '# Role/assignment PUTs are changes. First GET each exact ID and verify absent or byte-equivalent normalized properties.',
                '# Never overwrite a differing existing definition/assignment. Never retry an uncertain mutation blindly.']
    for d in manifest['roleDefinitions']:
        filename = 'role-' + d['key'] + '.json'
        save(requests / filename, d['request'])
        commands.append(f"az rest --method put --url 'https://management.azure.com{d['id']}?api-version=2022-04-01' --body '@{requests / filename}' --only-show-errors --output json")
    for a in manifest['roleAssignments']:
        if a['requiresWorkerReadback']:
            commands.append('# BLOCKED pending verified worker identity: ' + a['key'])
            continue
        filename = 'assignment-' + a['key'] + '.json'
        save(requests / filename, a['request'])
        if a['key'] == 'runtime-operate-job':
            commands.append('# GRANT LAST: exact job, attached identities, no secrets, pinned template and effective Blob boundaries must be verified first.')
        commands.append(f"az rest --method put --url 'https://management.azure.com{a['id']}?api-version=2022-04-01' --body '@{requests / filename}' --only-show-errors --output json")
    (output / 'apply.commands.sh.txt').write_text('\n'.join(commands) + '\n')
    digest = hashlib.sha256((output / 'manifest.json').read_bytes()).hexdigest()
    (output / 'manifest.sha256').write_text(digest + '  manifest.json\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--worker-identity', type=Path, help='az identity show JSON or retained verified identity receipt with tenant/client/principal/resource IDs.')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    observed = json.loads(args.worker_identity.read_text()) if args.worker_identity else None
    write(args.output, build(observed))
    print('Prepared local requests only; no Azure call. Worker assignments ' + ('resolved.' if observed else 'blocked pending readback.'))
