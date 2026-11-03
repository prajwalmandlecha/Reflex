import asyncio, os
import asyncpg

async def main():
    dsn = os.environ['DATABASE_URL'].replace('postgresql+asyncpg://', 'postgres://')
    conn = await asyncpg.connect(dsn)
    rows = await conn.fetch("SELECT id, ts, agent_id, agent_class_id, action, params, response_data, decision, deny_stage, governance_overhead_ms, reason, prev_hash, entry_hash FROM audit_log ORDER BY id ASC")
    from app.routes.audit import _compute_entry_hash
    prev = ''
    fixed = 0
    async with conn.transaction():
        for r in rows:
            h = _compute_entry_hash(prev, r, "current")
            if h != r['entry_hash'] or (r['prev_hash'] or '') != prev:
                await conn.execute("UPDATE audit_log SET prev_hash=$1, entry_hash=$2 WHERE id=$3", prev, h, r['id'])
                fixed += 1
            prev = h
    print(f"re-anchored {fixed} of {len(rows)}")
    await conn.close()

asyncio.run(main())
