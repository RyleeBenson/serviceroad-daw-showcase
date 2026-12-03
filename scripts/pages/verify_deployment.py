"""Read back the exact Pages project/deployment without logging account responses."""
import json
import os
from pathlib import Path
import re
import sys
import time
import urllib.error
import urllib.request

ACCOUNT = '<CLOUDFLARE_ACCOUNT_ID>'
PROJECT = 'serviceroad-daw'
PROJECT_ID = '67686889-250f-47ee-a4e9-453e7171bc34'
PUBLIC_ORIGIN = 'https://serviceroad-daw.pages.dev'
BASE = 'https://api.cloudflare.com/client/v4/accounts/' + ACCOUNT + '/pages/projects/' + PROJECT
UUID = r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
MAX_PAGES = 20
MAX_RECORDS = 500


def require(condition, message):
    if not condition:
        raise ValueError(message)


def deployment_urls(log):
    urls = set(re.findall(r'https://([a-z0-9]+\.serviceroad-daw\.pages\.dev)(?:/|\s|$)', log))
    require(len(urls) == 1, 'Expected exactly one immutable Pages deployment URL')
    return 'https://' + urls.pop()


def verify(record, selection, url, origin=None):
    require(record.get('url', '').rstrip('/') == url, 'deployment URL mismatch')
    require(re.fullmatch(r'[0-9a-f-]{36}', record.get('id', '')) is not None, 'invalid deployment ID')
    metadata = record.get('deployment_trigger', {}).get('metadata', {})
    require(metadata.get('commit_hash') == selection['tested_commit'] and metadata.get('branch') == selection['branch'], 'deployment commit/branch mismatch')
    require(record.get('environment') == ('production' if selection['branch'] == 'main' else 'preview'), 'deployment environment mismatch')
    if selection['branch'] == 'main' and origin is not None:
        require(record.get('env_vars') == root_bindings(origin), 'Deployed production runtime bindings mismatch')
    stage = record.get('latest_stage', {})
    require(stage.get('status') not in ('failure', 'canceled'), 'Pages deployment failed')
    return stage.get('name') == 'deploy' and stage.get('status') == 'success'


def api_origin(value):
    # This is a syntax/scope check, not proof of an actual or qualified Azure app.
    require(isinstance(value, str) and re.fullmatch(
        r'https://ca-serviceroad-control-api\.[a-z0-9]+(?:-[a-z0-9]+)*\.westus3\.azurecontainerapps\.io', value) is not None,
        'Expected the exact qualified isolated Azure CPU origin')
    return value


def root_bindings(origin):
    return {'CONTROL_API_ORIGIN': {'type': 'plain_text', 'value': api_origin(origin)},
            'CONTROL_PUBLIC_ORIGIN': {'type': 'plain_text', 'value': PUBLIC_ORIGIN}}


def verify_root_bindings(project, origin):
    actual = project.get('deployment_configs', {}).get('production', {}).get('env_vars', {})
    require(actual == root_bindings(origin), 'Production runtime bindings do not exactly match the qualified root configuration')


def fetch_resource(suffix, *, payload=None, envelope=False):
    # No redirects are accepted so authorization cannot cross to another origin.
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args):
            return None
    allowed = suffix in ('', '/deployments') or re.fullmatch('/deployments/' + UUID, suffix) is not None
    page = re.fullmatch(r'/deployments\?page=([1-9][0-9]*)', suffix)
    require(allowed or (page is not None and 2 <= int(page[1]) <= MAX_PAGES), 'Unexpected Pages API resource')
    require(os.environ.get('CLOUDFLARE_ACCOUNT_ID', ACCOUNT) == ACCOUNT, 'Unexpected Cloudflare account')
    require(os.environ.get('CLOUDFLARE_PAGES_PROJECT', PROJECT) == PROJECT, 'Unexpected Pages project')
    require(payload is None or suffix == '', 'Only the fixed Pages project may be configured')
    token = os.environ.get('CLOUDFLARE_API_TOKEN', '')
    require(bool(token), 'Pages API credential is unavailable')
    headers = {'Authorization': 'Bearer ' + token, 'Accept': 'application/json'}
    if payload is not None:
        headers['Content-Type'] = 'application/json'
    req = urllib.request.Request(BASE + suffix, headers=headers,
        method='GET' if payload is None else 'PATCH',
        data=None if payload is None else json.dumps(payload, separators=(',', ':')).encode())
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=30) as response:
            require(response.status == 200, 'Unexpected Pages API status')
            data = response.read(4 * 1024 * 1024 + 1)
            require(len(data) <= 4 * 1024 * 1024, 'oversize Pages response')
            result = json.loads(data)
    except urllib.error.HTTPError as error:
        raise RuntimeError('Pages API request failed, HTTP ' + str(error.code)) from None
    except (urllib.error.URLError, OSError, ValueError, TypeError):
        raise RuntimeError('Pages API request or response validation failed') from None
    require(isinstance(result, dict) and result.get('success') is True and 'result' in result, 'Pages readback unsuccessful')
    return result if envelope else result['result']


def preflight(project, origin=None):
    require(project.get('id') == PROJECT_ID and project.get('name') == PROJECT, 'unexpected Pages project identity')
    require(project.get('source') is None and project.get('production_branch') == 'main', 'unexpected delivery owner or production branch')
    require(project.get('subdomain') == 'serviceroad-daw.pages.dev', 'unexpected Pages hostname')
    for lane in ('production', 'preview'):
        config = project.get('deployment_configs', {}).get(lane, {})
        require(config.get('fail_open') is False and config.get('compatibility_date') == '2026-10-01', 'Functions fail-closed/date configuration is unverified: ' + lane)

    if origin is not None:
        verify_root_bindings(project, origin)


def lookup_deployment(url, resource, deadline=None):
    # Leave per_page unset: the live API rejected 100 (HTTP 400/code 8000024).
    # All pagination fields are optional in the API schema. A matching candidate
    # can be resolved by exact UUID detail without claiming a globally complete list.
    seen, matches, totals = set(), [], {}
    for page in range(1, MAX_PAGES + 1):
        require(deadline is None or time.monotonic() < deadline, 'Deployment lookup deadline exceeded')
        response = resource('/deployments' if page == 1 else '/deployments?page=' + str(page), envelope=True)
        require(isinstance(response, dict), 'Invalid deployment listing envelope')
        records, info = response.get('result'), response.get('result_info', {})
        require(isinstance(records, list) and isinstance(info, dict), 'Invalid deployment listing')
        require(len(seen) + len(records) <= MAX_RECORDS, 'Deployment lookup record bound exceeded')
        for key in ('page', 'per_page', 'count', 'total_count', 'total_pages'):
            if key in info:
                require(type(info[key]) is int and info[key] >= (1 if key in ('page', 'per_page') else 0), 'Invalid deployment pagination')
        require(info.get('page', page) == page and info.get('count', len(records)) == len(records), 'Deployment page/count mismatch')
        require(len(records) <= info.get('per_page', MAX_RECORDS), 'Deployment page size mismatch')
        for key in ('per_page', 'total_count', 'total_pages'):
            if key in info:
                require(key not in totals or totals[key] == info[key], 'Deployment pagination changed during lookup')
                totals[key] = info[key]
        for record in records:
            require(isinstance(record, dict) and isinstance(record.get('id'), str) and re.fullmatch(UUID, record['id']) is not None and isinstance(record.get('url'), str), 'Invalid deployment listing record')
            require(record['id'] not in seen, 'Repeated deployment across pages')
            seen.add(record['id'])
            if record['url'].rstrip('/') == url:
                matches.append(record)
        require(len(matches) <= 1, 'ambiguous deployment URL')
        count, pages = totals.get('total_count'), totals.get('total_pages')
        if count is not None and pages is not None and 'per_page' in totals:
            expected_pages = (count + totals['per_page'] - 1) // totals['per_page']
            require(pages == expected_pages or (count == 0 and pages == 1), 'Deployment pagination size/totals mismatch')
        require(count is None or count >= len(seen), 'Deployment total count mismatch')
        require(pages is None or pages >= page or (page == 1 and pages == 0 and not records), 'Deployment total pages mismatch')
        more = (pages is not None and page < pages) or (count is not None and len(seen) < count)
        if pages is not None and count is not None:
            require((page < pages) == (len(seen) < count), 'Conflicting deployment pagination totals')
        if not more:
            require(matches or pages is not None or count is not None, 'Deployment absent from an incomplete listing')
            return matches[0] if matches else None
        require(records, 'Empty deployment page before completion')
    raise ValueError('Deployment lookup page bound exceeded')


def readback(selection, url, origin, resource=fetch_resource, deadline=None):
    candidate = lookup_deployment(url, resource, deadline)
    if candidate is None:
        return None  # Complete lookup; a new upload may not be visible yet.
    deployment_id = candidate['id']
    detail = resource('/deployments/' + deployment_id)
    require(isinstance(detail, dict) and detail.get('id') == deployment_id and detail.get('project_id') == PROJECT_ID and detail.get('project_name') == PROJECT, 'Deployment project/ID mismatch')
    if not verify(detail, selection, url, origin):
        return None
    # A successful immutable hash alone does not prove that the root points to it.
    project = resource('')
    preflight(project, origin)
    if selection['branch'] == 'main':
        canonical = project.get('canonical_deployment')
        require(isinstance(canonical, dict) and canonical.get('id') == deployment_id, 'Current root deployment ID mismatch')
        require(canonical.get('project_id', PROJECT_ID) == PROJECT_ID and canonical.get('project_name', PROJECT) == PROJECT, 'Current root deployment project mismatch')
        require(verify(canonical, selection, url, origin), 'Current root deployment is not successful')
    return {'id': deployment_id, 'url': url, 'tested_commit': selection['tested_commit'], 'branch': selection['branch'], 'status': 'success'}


def main():
    if sys.argv[1] == 'preflight':
        preflight(fetch_resource(''), os.environ.get('PAGES_PRODUCTION_CONTROL_API_ORIGIN', ''))
        print('Direct Upload project, fail-closed Functions and exact production runtime bindings verified')
        raise SystemExit(0)
    selection = json.loads(Path(sys.argv[1]).read_text())
    url = deployment_urls(Path(sys.argv[2]).read_text())
    deadline = time.monotonic() + 300
    while True:
        receipt = readback(selection, url, os.environ.get('PAGES_PRODUCTION_CONTROL_API_ORIGIN', ''), fetch_resource, deadline)
        if receipt:
            print(json.dumps(receipt))
            break
        if time.monotonic() >= deadline:
            raise RuntimeError('Deployment readback is inconclusive; do not claim successful promotion')
        time.sleep(10)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Never echo provider response bodies, binding values or credential-bearing errors.
        sys.exit('Pages verification failed closed. Check project identity, qualified origin, bindings and deployment status.')
