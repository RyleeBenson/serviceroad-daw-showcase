#!/usr/bin/env python3
"""Render separately approved access changes. No authentication or cloud execution."""
import argparse
import copy
import ipaddress
import json
from pathlib import Path
import re
import sys
import uuid
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from target_config import load_target, resource_id

ROOT = Path(__file__).parent
SCHEMA = 'https://schema.management.azure.com/schemas/2018-05-01/subscriptionDeploymentTemplate.json#'
GROUP_SCHEMA = 'https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#'


def observed_inputs():
    t = load_target()
    observed = json.loads((ROOT / 'observed-inputs.2026-10-02.json').read_text())
    if observed['targetId'] != t['targetId']:
        raise ValueError('Observation target mismatch.')
    for purpose, identity in observed['identities'].items():
        if identity['name'] != t['identities'][purpose] or identity['tenantId'] != t['tenantId']:
            raise ValueError('Observed identity does not match the target/tenant.')
        for field in ('principalId', 'clientId'):
            if str(uuid.UUID(identity[field])) != identity[field]:
                raise ValueError('Invalid identity UUID.')
    ipaddress.IPv4Address(observed['natPublicIp'])
    return t, observed


def stable_id(*parts):
    return str(uuid.uuid5(uuid.NAMESPACE_URL, 'https://serviceroad.ca/azure/' + '/'.join(parts)))


def grant_template(stage):
    t, observed = observed_inputs()
    plan = json.loads(ROOT.parent.joinpath('permission-plan.v1.json').read_text())
    grants = plan['grants']
    if stage in ('cpu-iam-bootstrap', 'cpu-iam-steady'):
        selected = copy.deepcopy([g for g in grants if g['principal'] in ('pull', 'deploy')])
        if stage == 'cpu-iam-bootstrap':
            next(g for g in selected if 'Microsoft.App/containerApps/write' in g['actions'])['scope'] = plan['bootstrapOnlyReleaseGrant']['scope']
    elif stage == 'runtime-data-iam':
        selected = copy.deepcopy([g for g in grants if g['principal'] == 'runtime' and '/Microsoft.Storage/' in g['scope']])
    elif stage == 'provider-iam':
        selected = copy.deepcopy([g for g in grants if g['principal'] == 'runtime' and '/Microsoft.CognitiveServices/' in g['scope']])
    else:
        raise ValueError('Unknown IAM stage.')
    resources = []
    definitions = set()
    group_assignments = {}
    assignment_receipts = []
    for grant in selected:
        # Identical action sets share a role definition; actual assignments remain exact.
        permission_key = json.dumps([grant['actions'], grant['dataActions']], separators=(',', ':'))
        group_scope = grant['scope'].split('/providers/')[0]
        role_guid = stable_id(t['targetId'], 'role-v1', group_scope, permission_key)
        role_id = f"/subscriptions/{t['subscriptionId']}/providers/Microsoft.Authorization/roleDefinitions/{role_guid}"
        if role_id not in definitions:
            resources.append({'condition': "[variables('approvedScope')]", 'type':'Microsoft.Authorization/roleDefinitions', 'apiVersion':'2022-04-01', 'name':role_guid,
                              'properties':{'roleName':'ServiceRoadDAW ' + grant['principal'] + ' ' + role_guid[:8], 'description':grant['purpose'][:1024], 'type':'CustomRole',
                                            'assignableScopes':[group_scope], 'permissions':[{'actions':grant['actions'],'notActions':[],'dataActions':grant['dataActions'],'notDataActions':[]}]}})
            definitions.add(role_id)
        principal_id = observed['identities'][grant['principal']]['principalId']
        assignment_guid = stable_id(t['targetId'], 'assignment-v1', principal_id, grant['scope'], role_id)
        properties = {'roleDefinitionId':role_id, 'principalId':principal_id, 'principalType':'ServicePrincipal', 'description':'Reviewed ServiceRoadDAW ' + stage + '; no authority beyond this exact scope.'}
        if grant.get('condition'):
            properties.update(condition=grant['condition'], conditionVersion=grant['conditionVersion'])
        # ARM extension scopes are resource-relative within the deployment's RG.
        # An absolute ID here does not switch a subscription deployment into that RG.
        match = re.fullmatch(r'/subscriptions/([^/]+)/resourceGroups/([^/]+)(?:/providers/(.+))?', grant['scope'])
        if not match or match[1] != t['subscriptionId']:
            raise ValueError('An exact resource-group or resource scope in the target subscription is required.')
        assignment = {'condition': "[variables('approvedScope')]", 'type':'Microsoft.Authorization/roleAssignments',
                      'apiVersion':'2022-04-01', 'name':assignment_guid, 'properties':properties}
        if match[3]:
            assignment['scope'] = match[3]
        # RG-level assignments omit scope and inherit only the explicitly targeted RG.
        group_assignments.setdefault(match[2], []).append(assignment)
        assignment_receipts.append({'principal':grant['principal'],'scope':grant['scope'],'roleDefinitionId':role_id,'assignmentId':grant['scope']+'/providers/Microsoft.Authorization/roleAssignments/'+assignment_guid})
    for group_name, assignments in group_assignments.items():
        # Dependencies belong on the outer deployment, not across template boundaries.
        dependencies = list(dict.fromkeys(a['properties']['roleDefinitionId'] for a in assignments))
        resources.append({'condition': "[variables('approvedScope')]", 'type':'Microsoft.Resources/deployments',
                          'apiVersion':'2022-09-01', 'name':'serviceroad-' + stage + '-assignments',
                          'subscriptionId':t['subscriptionId'], 'resourceGroup':group_name, 'dependsOn':dependencies,
                          'properties':{'mode':'Incremental', 'expressionEvaluationOptions':{'scope':'Inner'},
                            'template':{'$schema':GROUP_SCHEMA, 'contentVersion':'1.0.0.0',
                              'variables':{'approvedScope':f"[and(equals(subscription().subscriptionId, '{t['subscriptionId']}'), equals(subscription().tenantId, '{t['tenantId']}'), equals(resourceGroup().name, '{group_name}'))]"},
                              'resources':assignments,
                              'outputs':{'scopeGuard':{'type':'string','value':"[if(variables('approvedScope'), 'APPROVED_SCOPE_CHECK_ASSIGNMENTS', 'BLOCKED_WRONG_SCOPE_NO_GRANTS')]"}}}}})
    return {'$schema':SCHEMA,'contentVersion':'1.0.0.0','metadata':{'stage':stage,'authorization':'Not executed. Requires explicit approval of actual principals, exact scopes/actions and conditions.'},
            'variables':{'approvedScope':f"[and(equals(subscription().subscriptionId, '{t['subscriptionId']}'), equals(subscription().tenantId, '{t['tenantId']}'))]"},
            'resources':resources,'outputs':{'scopeGuard':{'type':'string','value':"[if(variables('approvedScope'), 'APPROVED_SCOPE_CHECK_ASSIGNMENTS', 'BLOCKED_WRONG_SUBSCRIPTION_OR_TENANT_NO_GRANTS')]"},'assignmentManifest':{'type':'array','value':assignment_receipts}}}


def sql_network_template():
    t, _ = observed_inputs()
    p = t['preserved']
    subnet = resource_id(t, 'Microsoft.Network/virtualNetworks', t['network']['vnetName']) + '/subnets/' + t['network']['subnetName']
    return {'$schema':'https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#','contentVersion':'1.0.0.0',
            'variables':{'approvedScope':f"[and(equals(subscription().subscriptionId, '{t['subscriptionId']}'), equals(subscription().tenantId, '{t['tenantId']}'), equals(resourceGroup().name, '{p['resourceGroup']}'))]"},
            'resources':[{'condition':"[variables('approvedScope')]",'type':'Microsoft.Sql/servers/virtualNetworkRules','apiVersion':'2023-08-01','name':p['sqlServer']+'/vnet-serviceroad-daw-cpu-wus3',
                          'properties':{'virtualNetworkSubnetId':subnet,'ignoreMissingVnetServiceEndpoint':False}}],
            'outputs':{'scopeGuard':{'type':'string','value':"[if(variables('approvedScope'), 'APPROVED_SCOPE_CHECK_SQL_RULE', 'BLOCKED_WRONG_SCOPE_NO_SQL_RULE')]"}}}



def temporary_sql_firewall():
    t, observed = observed_inputs()
    browser = observed['sqlAdminBrowser']
    ipaddress.IPv4Address(browser['ip'])
    result = sql_network_template()
    result['resources'] = [{'condition':"[variables('approvedScope')]",'type':'Microsoft.Sql/servers/firewallRules','apiVersion':'2023-08-01',
                            'name':t['preserved']['sqlServer']+'/'+browser['temporaryRuleName'],
                            'properties':{'startIpAddress':browser['ip'],'endIpAddress':browser['ip']}}]
    result['metadata'] = {'authorization':'Temporary /32 for the separately approved SQL administrative session only. Recheck current IP and baseline before use; remove this exact rule after the session.'}
    return result


def cleanup_requests():
    t, observed = observed_inputs()
    bootstrap = grant_template('cpu-iam-bootstrap')['outputs']['assignmentManifest']['value']
    group = f"/subscriptions/{t['subscriptionId']}/resourceGroups/{t['resourceGroup']}"
    assignment = next(row for row in bootstrap if row['principal']=='deploy' and row['scope']==group)
    sql_rule = resource_id(t,'Microsoft.Sql/servers',t['preserved']['sqlServer'],t['preserved']['resourceGroup'])+'/firewallRules/'+observed['sqlAdminBrowser']['temporaryRuleName']
    return [
        {'method':'DELETE','url':'https://management.azure.com'+assignment['assignmentId']+'?api-version=2022-04-01',
         'preconditions':['Owner approved removing this temporary grant','First app exists and exact-app role assignment is verified','Read back exact role assignment principal/scope/role; do not delete another assignment']},
        {'method':'DELETE','url':'https://management.azure.com'+sql_rule+'?api-version=2023-08-01',
         'preconditions':['Owner approved temporary rule cleanup','SQL administrative session has ended','Read back this exact name and approved /32; restore verified original three-rule baseline without changing those original rules']}
    ]



def federation_template(receipt):
    t, _ = observed_inputs()
    claims = receipt.get('selectedClaims', {})
    expected = {'iss':'https://token.actions.githubusercontent.com','aud':'api://AzureADTokenExchange',
                'repository':'SelfMadeSE/ServiceRoadDAW','repository_owner_id':'273175456','actor_id':'273175456',
                'environment':'cpu-production','ref':'refs/heads/main',
                'workflow_ref':'SelfMadeSE/ServiceRoadDAW/.github/workflows/deploy-azure.yml@refs/heads/main'}
    if receipt.get('signatureVerified') is not True or any(claims.get(k)!=v for k,v in expected.items()):
        raise ValueError('A verified exact deployment-job claims receipt is required; never infer the subject.')
    subject = claims.get('sub')
    if not isinstance(subject,str) or not 1 <= len(subject) <= 600 or re.search(r'[\x00-\x1f\x7f]',subject):
        raise ValueError('Invalid or unsupported federation subject.')
    return {'$schema':'https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#','contentVersion':'1.0.0.0',
            'metadata':{'authorization':'Requires independent verification of the trusted GitHub run/receipt and explicit action-time owner approval. Receipt JSON alone is not approval.'},
            'variables':{'approvedScope':f"[and(equals(subscription().subscriptionId, '{t['subscriptionId']}'), equals(subscription().tenantId, '{t['tenantId']}'), equals(resourceGroup().name, '{t['resourceGroup']}'))]"},
            'resources':[{'condition':"[variables('approvedScope')]",'type':'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials','apiVersion':'2023-01-31',
                          'name':t['identities']['deploy']+'/github-cpu-production','properties':{'issuer':claims['iss'],'audiences':[claims['aud']],'subject':subject}}],
            'outputs':{'scopeGuard':{'type':'string','value':"[if(variables('approvedScope'), 'APPROVED_SCOPE_CHECK_EXACT_FEDERATION', 'BLOCKED_WRONG_SCOPE_NO_FEDERATION')]"}}}


def sql_runtime_script():
    t, observed = observed_inputs()
    plan = json.loads(ROOT.parent.joinpath('permission-plan.v1.json').read_text())
    identity = observed['identities']['runtime']
    name = identity['name']
    # Azure SQL service-principal SID is its application/client ID, not ARM principalId.
    sid = '0x' + uuid.UUID(identity['clientId']).bytes_le.hex()
    statements = ["-- Owner approval and an existing authorized SQL administrative connection are required.",
                  "-- No Graph lookup/grant: documented Azure SQL CREATE USER WITH SID, TYPE=E.",
                  "-- Identity clientId: " + identity['clientId'] + '; Azure RBAC principalId (not SID): ' + identity['principalId'],
                  "IF @@TRANCOUNT <> 0 BEGIN RAISERROR('Use a fresh session without an existing transaction.',16,1); RETURN; END;",
                  "SET XACT_ABORT ON;", "DECLARE @serverName nvarchar(256) = LOWER(CONVERT(nvarchar(256),SERVERPROPERTY('ServerName')));",
                  f"IF @serverName IS NULL OR @serverName NOT IN (N'{t['preserved']['sqlServer']}',N'{t['preserved']['sqlServer']}.database.windows.net') THROW 51006, 'Unexpected logical SQL server; inspect ServerName before any security change.', 1;",
                  f"IF DB_NAME() <> N'{t['preserved']['sqlDatabase']}' THROW 51000, 'Wrong database; no changes applied.', 1;",
                  "BEGIN TRY", "BEGIN TRANSACTION;", f"DECLARE @expectedSid binary(16) = {sid};",
                  f"IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name=N'{name}' AND (sid<>@expectedSid OR type<>'E')) THROW 51001, 'Existing principal identity mismatch.', 1;",
                  f"IF EXISTS (SELECT 1 FROM sys.database_principals WHERE sid=@expectedSid AND name<>N'{name}') THROW 51002, 'Identity already has another database principal; review first.', 1;",
                  f"IF USER_ID(N'{name}') IS NULL CREATE USER [{name}] WITH SID = {sid}, TYPE = E;",
                  f"IF EXISTS (SELECT 1 FROM sys.database_role_members WHERE member_principal_id=USER_ID(N'{name}')) THROW 51003, 'Unexpected existing role memberships require review.', 1;",
                  "DECLARE @allowed TABLE(class int NOT NULL, major_id int NOT NULL, permission_name sysname NOT NULL);",
                  "INSERT @allowed VALUES (0,0,'CONNECT');"]
    for table, actions in plan['sql']['objectPermissions'].items():
        statements.append(f"IF OBJECT_ID(N'{table}',N'U') IS NULL THROW 51004, 'Required application table is absent; no migration is authorized.', 1;")
        for action in actions:
            statements.append(f"INSERT @allowed VALUES (1,OBJECT_ID(N'{table}'),'{action}');")
    statements += [f"IF EXISTS (SELECT 1 FROM sys.databases WHERE name=DB_NAME() AND owner_sid=@expectedSid) THROW 51007, 'Runtime identity owns the database; operator review required.', 1;",
                   f"IF EXISTS (SELECT 1 FROM sys.schemas WHERE principal_id=USER_ID(N'{name}')) THROW 51008, 'Runtime identity owns a schema; operator review required.', 1;",
                   f"IF EXISTS (SELECT 1 FROM sys.objects WHERE principal_id=USER_ID(N'{name}')) THROW 51009, 'Runtime identity owns an object; operator review required.', 1;",
                   f"IF EXISTS (SELECT 1 FROM sys.database_principals WHERE owning_principal_id=USER_ID(N'{name}')) THROW 51010, 'Runtime identity owns a database principal or role; operator review required.', 1;",
                   f"IF EXISTS (SELECT 1 FROM sys.database_permissions p WHERE p.grantee_principal_id=USER_ID(N'{name}') AND (p.state<>'G' OR p.minor_id<>0 OR NOT EXISTS (SELECT 1 FROM @allowed a WHERE a.class=p.class AND a.major_id=p.major_id AND a.permission_name COLLATE DATABASE_DEFAULT=p.permission_name COLLATE DATABASE_DEFAULT))) THROW 51005, 'Unexpected existing direct permission requires review.', 1;", f"GRANT CONNECT TO [{name}];"]
    for table, actions in plan['sql']['objectPermissions'].items():
        if not re.fullmatch(r'dbo\.[A-Za-z0-9_]+', table) or not set(actions) <= {'SELECT','INSERT','UPDATE'}:
            raise ValueError('Unexpected SQL permission target.')
        statements.append(f"GRANT {', '.join(actions)} ON OBJECT::{table} TO [{name}];")
    statements += ["COMMIT TRANSACTION;", "END TRY", "BEGIN CATCH", "IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;", "THROW;", "END CATCH;", "-- Metadata-only readback; does not select application rows.",
                   f"SELECT name,type_desc,CONVERT(uniqueidentifier,sid) AS client_id FROM sys.database_principals WHERE name=N'{name}';",
                   f"SELECT p.class_desc,OBJECT_SCHEMA_NAME(p.major_id) AS schema_name,OBJECT_NAME(p.major_id) AS object_name,p.permission_name,p.state_desc FROM sys.database_permissions p WHERE p.grantee_principal_id=USER_ID(N'{name}') ORDER BY p.class,p.major_id,p.permission_name;"]
    return '\n'.join(statements)+'\n'


def t4_patch(current):
    t, observed = observed_inputs()
    if current.get('id','').casefold() != observed['rendererResourceId'].casefold():
        raise ValueError('Exact T4 resource readback is required.')
    props = current['properties']
    if props.get('latestReadyRevisionName') != t['preserved']['rendererRevision'] or props.get('latestRevisionName') != t['preserved']['rendererRevision']:
        raise ValueError('T4 revision changed; do not apply an ingress-only patch without review.')
    containers = props['template']['containers']
    if len(containers) != 1 or containers[0]['image'] != '<registry>.azurecr.io/audio-cpp-yue2@' + t['preserved']['rendererImageDigest']:
        raise ValueError('T4 image differs from the preserved renderer digest.')
    ingress = props['configuration']['ingress']
    if ingress.get('external') is not True or ingress.get('allowInsecure') is not False or ingress.get('targetPort') != 8080:
        raise ValueError('T4 HTTPS ingress baseline differs.')
    rules = ingress.get('ipSecurityRestrictions')
    if not isinstance(rules,list) or not rules:
        raise ValueError('Existing owner allowlist must be present; never infer its IP.')
    for rule in rules:
        network = ipaddress.ip_network(rule['ipAddressRange'])
        if rule.get('action') != 'Allow' or network.version != 4 or network.prefixlen != 32:
            raise ValueError('Unexpected current T4 restriction; operator review required.')
    nat_range = observed['natPublicIp'] + '/32'
    if any(r.get('name') == 'serviceroad-daw-nat' or r.get('ipAddressRange') == nat_range for r in rules):
        raise ValueError('NAT rule already exists or name conflicts; read/verify rather than duplicate.')
    updated = copy.deepcopy(rules) + [{'name':'serviceroad-daw-nat','description':'Approved isolated CPU NAT HTTPS egress','action':'Allow','ipAddressRange':nat_range}]
    return {'properties':{'configuration':{'ingress':{'ipSecurityRestrictions':updated}}}}


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage',choices=['cpu-iam-bootstrap','cpu-iam-steady','runtime-data-iam','provider-iam','sql-network','sql-runtime','sql-admin-firewall','t4-network','cleanup-requests','federation'])
    parser.add_argument('--t4-readback',type=Path)
    parser.add_argument('--claims-receipt',type=Path)
    args=parser.parse_args()
    if args.stage == 'federation' and not args.claims_receipt:
        parser.error('federation requires --claims-receipt from the verified trusted run; no subject is inferred')
    if args.stage == 't4-network' and not args.t4_readback:
        parser.error('t4-network requires complete --t4-readback ARM JSON; UI snapshots are insufficient')
    try:
        if args.stage=='sql-runtime':print(sql_runtime_script(),end='')
        else:
            result=federation_template(json.loads(args.claims_receipt.read_text())) if args.stage=='federation' and args.claims_receipt else cleanup_requests() if args.stage=='cleanup-requests' else temporary_sql_firewall() if args.stage=='sql-admin-firewall' else sql_network_template() if args.stage=='sql-network' else t4_patch(json.loads(args.t4_readback.read_text())) if args.stage=='t4-network' and args.t4_readback else grant_template(args.stage)
            print(json.dumps(result,indent=2))
    except (ValueError,KeyError,TypeError,OSError) as error:
        sys.exit(str(error))
