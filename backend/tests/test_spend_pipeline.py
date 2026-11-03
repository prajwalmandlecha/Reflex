"""The full spend pipeline: governed call → live spend surfaces in the API."""


def test_governed_call_surfaces_in_spend(admin_token, agent_token):
    from tests.conftest import http, GATEWAY
    import json, urllib.request

    st, before = http("/api/v1/dashboard/spend", token=admin_token)
    before_total = before["total_cents"]

    # $25 governed transfer
    r = urllib.request.Request(
        f"{GATEWAY}/mcp",
        data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "bk-transfer", "arguments": {"amount": 25, "fromId": 1, "toId": 2}}}).encode(),
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {agent_token}"},
        method="POST",
    )
    urllib.request.urlopen(r)

    import time
    time.sleep(11)  # spend readout caches 10s
    st, after = http("/api/v1/dashboard/spend", token=admin_token)
    assert after["total_cents"] >= before_total + 2500, (
        f"spend did not surface: before={before_total} after={after['total_cents']}"
    )


def test_denied_call_consumes_no_budget(admin_token, agent_token):
    from tests.conftest import http, GATEWAY
    import json, urllib.request

    st, before = http("/api/v1/dashboard/spend", token=admin_token)

    # over the class cap ($1M/day) — denied, must not consume budget
    r = urllib.request.Request(
        f"{GATEWAY}/mcp",
        data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name":"bk-transfer", "arguments": {"amount": 500000, "fromId": 1, "toId": 2}}}).encode(),
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {agent_token}"},
        method="POST",
    )
    resp = json.loads(urllib.request.urlopen(r).read())
    assert '"allow":false' in resp["result"]["content"][0]["text"]

    st, after = http("/api/v1/dashboard/spend", token=admin_token)
    assert after["total_cents"] == before["total_cents"], "DENIED CALL CONSUMED BUDGET"
