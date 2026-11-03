"""Kill switch: halt blocks everything, resume un-blocks — the fleet must
never stay bricked after resume."""


def test_halt_blocks_resume_unblocks(admin_token, agent_token):
    from tests.conftest import http, GATEWAY
    import json, urllib.request

    def gateway_call():
        r = urllib.request.Request(
            f"{GATEWAY}/mcp",
            data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "bk-rates", "arguments": {}}}).encode(),
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {agent_token}"},
            method="POST",
        )
        return json.loads(urllib.request.urlopen(r).read())

    st, _ = http("/api/v1/fleet/halt", None, "POST", admin_token)
    assert st == 200
    decision = gateway_call()["result"]["content"][0]["text"]
    assert '"allow":false' in decision

    st, _ = http("/api/v1/fleet/halt", None, "DELETE", admin_token)
    assert st == 200
    decision = gateway_call()["result"]["content"][0]["text"]
    assert '"allow":false' not in decision, "FLEET STILL BRICKED AFTER RESUME"
