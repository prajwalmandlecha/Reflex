"""Smoke: every critical surface answers correctly."""


def test_health():
    from tests.conftest import http
    st, _ = http("/health")
    assert st == 200


def test_login_bad_password_401(admin_token):
    from tests.conftest import http
    st, _ = http("/api/v1/auth/login", {"email": "admin@reflex.local", "password": "wrong"}, "POST")
    assert st == 401


def test_me_requires_token():
    from tests.conftest import http
    st, _ = http("/api/v1/auth/me")
    assert st == 401


def test_tools_endpoint_requires_auth():
    from tests.conftest import http
    st, _ = http("/api/v1/tools")
    assert st == 401


def test_internal_config_requires_internal_token():
    from tests.conftest import http
    st, _ = http("/internal/config/anything")
    assert st in (401, 403)


def test_dashboard_summary_admin(admin_token):
    from tests.conftest import http
    st, d = http("/api/v1/dashboard/summary", token=admin_token)
    assert st == 200
    assert "agents" in d


def test_spend_endpoint_shape(admin_token):
    from tests.conftest import http
    st, d = http("/api/v1/dashboard/spend", token=admin_token)
    assert st == 200
    for key in ("day", "classes", "total_cents"):
        assert key in d


def test_dual_verify(admin_token):
    from tests.conftest import http
    st, d = http("/api/v1/audit/verify", token=admin_token)
    assert st == 200
    assert d["valid"] is True, f"tool chain broken: {d.get('error_message')}"
    assert d["ops_trail"]["valid"] is True, f"ops trail broken: {d['ops_trail'].get('error_message')}"
