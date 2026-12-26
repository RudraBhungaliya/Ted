import json

from fastapi import (
    APIRouter,
    WebSocket,
    WebSocketDisconnect
)

from app.core.logging import logger
from app.services.realtime.manager import ( manager )
from app.services.audio.stt import stt_service
from app.services.realtime.sse import (
    stream_interview
)

router = APIRouter()

async def handle_message(session_id : str, message : dict) :
    # Starlette may send both keys, with None for the unused one.
    if message.get("text") is not None :
        try :
            data = json.loads(message["text"])
        except json.JSONDecodeError :
            data = None

        query = data.get("query") if isinstance(data, dict) else None

        if not isinstance(query, str) or not query.strip() :
            await manager.send_json(
                session_id, {
                    "type" : "error",
                    "data" : 'Expected {"query": "..."}',
                }
            )
            return
    elif message.get("bytes") :
        query = await stt_service.transcribe(message["bytes"])

        if not query.strip() :
            return

        await manager.send_json(
            session_id, {
                "type" : "transcript",
                "data" : query,
            }
        )
    else :
        return

    manager.append_transcript(session_id, query)
    await stream_interview(session_id, query)


@router.websocket("/ws/{session_id}")
async def websocket_endpoint(
    websocket : WebSocket,
    session_id : str,
) :
    await manager.connect(session_id, websocket)

    try :
        while True :
            message = await websocket.receive()

            # receive() returns this message instead of raising
            if message["type"] == "websocket.disconnect" :
                break

            try :
                await handle_message(session_id, message)
            except WebSocketDisconnect :
                raise
            except Exception as e :
                # One failed provider call should not end the connection
                logger.error(f"Stream request failed : {str(e)}")
                await manager.send_json(
                    session_id, {
                        "type" : "error",
                        "data" : "Request failed",
                    }
                )
    except WebSocketDisconnect :
        pass
    finally :
        manager.disconnect(session_id, websocket)
