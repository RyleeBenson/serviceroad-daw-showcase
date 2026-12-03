# Cloudflare delivery configuration

GitHub Actions → Pages Direct Upload is the single web deployment owner for the
private `SelfMadeSE/ServiceRoadDAW` repository. The `serviceroad-daw` project exists
with production branch `main`, no Git source and zero deployments at the October 1,
2026 readback. Native Git is not a second publisher.

The default-disabled, owner-dispatched `deploy-pages.yml` promotes the exact CI-tested static and
precompiled Functions artifact. Production requires current main; previews require
an open, current, non-draft same-repo PR targeting main. Neither credentialed builds
nor GPU builds are part of web promotion. Required Access root/wildcard coverage,
exact owner/admin dispatch approval, secure credential handoff and separate
preview runtime origin/audience configuration remain release prerequisites.

See [the complete artifact, approval and authentication contract](../../docs/CLOUDFLARE.md)
and [Azure production gates](../azure/PRODUCTION-GATES.md). The relative `/control`
path comes from `apps/web/functions/control`; published static files are under
`apps/web/static`. `_headers` and `_redirects` here are reference copies.

Existing `music.serviceroad.ca` DNS/Access are unchanged. A project record or local
patch is not proof of deployment, authentication or end-to-end functionality.
