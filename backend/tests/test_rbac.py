"""RBAC: the permission matrix actually enforced."""


def test_operator_cannot_create_users(operator_token):
    from tests.conftest import http
    st, _ = http("/api/v1/users", {"email": "x@x.local", "full_name": "X", "password": "Xpass123!", "role": "admin"}, "POST", operator_token)
    assert st == 403


def test_operator_cannot_write_fleet_caps(operator_token):
    from tests.conftest import http
    st, _ = http("/api/v1/fleet-caps", {"caps": {}, "rate_limits": {}}, "PUT", operator_token)
    assert st == 403


def test_operator_can_create_instances(operator_token):
    from tests.conftest import http, unique
    iid = unique("agent")
    st, inst = http("/api/v1/agents", {"id": iid, "class_id": "banking-full", "name": "rbac"}, "POST", operator_token)
    assert st in (200, 201)
    http(f"/api/v1/agents/{iid}", None, "DELETE", operator_token)


def test_auditor_can_read_audit(admin_token):
    import uuid
    from tests.conftest import http, unique
    email = f"it-audit-{uuid.uuid4().hex[:6]}@reflex.local"
    st, u = http("/api/v1/users", {"email": email, "full_name": "Auditor", "password": "AudPass123!", "role": "auditor"}, "POST", admin_token)
    uid = u["id"]
    st, d = http("/api/v1/auth/login", {"email": email, "password": "AudPass123!"}, "POST")
    st, _ = http("/api/v1/audit?limit=1", token=d["token"])
    assert st == 200
    http(f"/api/v1/users/{uid}", None, "DELETE", admin_token)


def test_auditor_cannot_deploy_guardrails(admin_token):
    from tests.conftest import http, unique
    email = unique('audit')
    st, u = http("/api/v1/users", {"email": email, "full_name": "Auditor", "password": "AudPass123!", "role": "auditor"}, "POST", admin_token)
    uid = u["id"]
    st, d = http("/api/v1/auth/login", {"email": email, "password": "AudPass123!"}, "POST")
    st, _ = http("/api/v1/guardrails/import", {"manifest_yaml": "schema_version: '1.0'\nmetadata:\n  name: x\n  scope: global\n", "changed_by": "auditor"}, "POST", d["token"])
    assert st == 403
    http(f"/api/v1/users/{uid}", None, "DELETE", admin_token)
