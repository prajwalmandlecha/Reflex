"""E2E test fixtures — run against the live compose stack (localhost).

CI: the workflow boots the full compose stack, waits for health, then runs
this suite. Tests are self-cleaning: entities use unique ids and are deleted.
"""

import json
import urllib.error
import urllib.request
import uuid

import pytest

BASE = "http://localhost:8000"
GATEWAY = "http://localhost:8080"
ADMIN = {"email": "admin@reflex.local", "password": "AdminPass123!"}


def http(path, data=None, method="GET", token=None, base=BASE, raw=False):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    r = urllib.request.Request(
        f"{base}{path}",
        data=(json.dumps(data).encode() if data is not None else None),
        headers=headers,
        method=method,
    )
    try:
        resp = urllib.request.urlopen(r)
        body = resp.read()
        return resp.status, (body if raw else (json.loads(body) if body else None))
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:300]


def _login(email, password):
    st, d = http("/api/v1/auth/login", {"email": email, "password": password}, "POST")
    if st != 200:
        pytest.skip(f"Stack unreachable or login failed ({st}) — is compose up?")
    return d["token"]


@pytest.fixture(scope="session")
def admin_token():
    return _login(ADMIN["email"], ADMIN["password"])


@pytest.fixture(scope="session")
def agent_token(admin_token):
    st, d = http("/api/v1/tokens", {"agent_id": "banking-full-814131"}, "POST", admin_token)
    assert st == 200, f"token mint failed: {d}"
    return d["token"]


@pytest.fixture(scope="session")
def operator_token(admin_token):
    """A live operator account for RBAC-positive tests; deleted after."""
    email = f"it-{uuid.uuid4().hex[:8]}@reflex.local"
    st, u = http("/api/v1/users", {"email": email, "full_name": "IT Operator", "password": "OpPass123!", "role": "operator"}, "POST", admin_token)
    assert st in (200, 201), f"operator create failed: {u}"
    uid = u["id"]
    st, d = http("/api/v1/auth/login", {"email": email, "password": "OpPass123!"}, "POST")
    assert st == 200
    yield d["token"]
    http(f"/api/v1/users/{uid}", None, "DELETE", admin_token)


def unique(prefix):
    return f"it-{uuid.uuid4().hex[:10]}-{prefix}"
