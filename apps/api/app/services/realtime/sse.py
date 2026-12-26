import json
from collections.abc import AsyncIterator

from fastapi.responses import StreamingResponse

from app.services.realtime.manager import ( manager )
from app.services.interview.pipeline import ( run_pipeline )

async def stream_interview(
    session_id  : str,
    query : str,
) :
    async for token in run_pipeline(query) :
        await manager.send_json(
            session_id,
            {
                "type" : "token",
                "data" : token,
            }
        )


def create_sse(events : AsyncIterator[dict]) -> StreamingResponse :
    """Streams {"event", "data"} dicts as server-sent events.

    `data` is JSON-encoded, because a raw newline would end the SSE field.
    """
    async def encode() :
        try :
            async for event in events :
                yield f"event: {event['event']}\ndata: {json.dumps(event['data'])}\n\n"
        except Exception :
            # The 200 status is already sent, so report the failure in-band.
            # Providers log the details themselves.
            yield 'event: error\ndata: "AI response failed"\n\n'

    return StreamingResponse(
        encode(),
        media_type="text/event-stream",
        headers={"Cache-Control" : "no-cache"},
    )
