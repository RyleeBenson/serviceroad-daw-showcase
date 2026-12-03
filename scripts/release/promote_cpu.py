"""Promote one already loaded image. No rebuild, runtime execution, or mutable-tag pull."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

from cpu_artifact import require, validate_manifest


def docker(*args):
    return subprocess.check_output(['docker', *args], text=True).strip()


def promote(manifest, selection, repository, command=docker):
    validate_manifest(manifest, selection)
    require(re.fullmatch(r'[a-z0-9.-]+/[a-z0-9/_-]+', repository) is not None, 'invalid approved image repository')
    image = manifest['image']
    def inspect(ref):
        info = json.loads(command('image', 'inspect', ref))
        require(len(info) == 1 and info[0]['Id'] == image['id'], 'promoted image config identity mismatch')
        require(info[0]['Config']['Labels']['org.opencontainers.image.revision'] == selection['source']['commit'], 'image source label mismatch')
        return info[0]
    inspect(image['tag'])
    tag = repository + ':' + selection['source']['commit']
    command('tag', image['tag'], tag)
    command('push', tag)
    refs = [ref for ref in inspect(tag)['RepoDigests'] if re.fullmatch(re.escape(repository) + r'@sha256:[0-9a-f]{64}', ref)]
    require(len(refs) == 1, 'ambiguous promoted registry digest')
    reference = refs[0]
    command('pull', reference)
    require(reference in inspect(reference)['RepoDigests'], 'pulled registry digest mismatch')
    return {'format': 1, 'selection': selection, 'source': manifest['source'],
            'image_id': image['id'], 'archive_sha256': image['archive_sha256'],
            'registry_reference': reference, 'pages': manifest['pages']}


if __name__ == '__main__':
    manifest = json.loads(Path(sys.argv[1]).read_text())
    selection = json.loads(Path(sys.argv[2]).read_text())
    receipt = promote(manifest, selection, sys.argv[3])
    Path(sys.argv[4]).write_text(json.dumps(receipt, sort_keys=True))
    with open(os.environ['GITHUB_ENV'], 'a') as output:
        output.write('CONTROL_IMAGE=' + receipt['registry_reference'] + '\n')
