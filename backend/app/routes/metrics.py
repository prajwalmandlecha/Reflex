"""Metrics snapshot routes (/api/v1/metrics/snapshot)."""

from fastapi import APIRouter, Depends
from app.auth import require_permission
from app import event_processor as event_processor_module

router = APIRouter(prefix="/api/v1/metrics", tags=["Metrics"])


@router.get("/snapshot")
async def get_metrics_snapshot(_user: dict = Depends(require_permission("settings:read"))):
    # Read the module attribute, not an imported binding: init_event_processor()
    # rebinds app.event_processor.event_processor at startup, so a
    # `from app.event_processor import event_processor` snapshot would stay None
    # forever and this endpoint would always report "event_processor_offline".
    processor = event_processor_module.event_processor
    if processor is None:
        return {"total_requests": 0, "status": "event_processor_offline"}
    snapshot = processor.metrics_buffer.snapshot()
    snapshot["status"] = "ok"
    return snapshot
