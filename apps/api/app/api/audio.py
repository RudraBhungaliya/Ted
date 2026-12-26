from fastapi import APIRouter
from fastapi import WebSocket
from fastapi import WebSocketDisconnect

from app.core.logging import logger
from app.services.realtime.manager import manager
from app.services.audio.stt import stt_service
from app.services.interview.pipeline import run_pipeline

router = APIRouter()

async def handle_audio(session_id : str, audio_chunk : bytes) :
    transcript = await stt_service.transcribe(audio_chunk)

    if not transcript.strip() :
        return

    manager.append_transcript(session_id, transcript)

    await manager.send_json(
        session_id,
        {
            "type" : "partial_transcript",
            "data" : transcript,
        }
    )

    response = ""

    async for token in run_pipeline(manager.get_full_transcript(session_id)) :
        response += token
        await manager.send_json(
            session_id,
            {
                "type" : "response_token",
                "data" : token,
            }
        )

    await manager.send_json(
        session_id,
        {
            "type" : "response_end",
            "data" : response,
        }
    )


@router.websocket("/ws/audio/{session_id}")
async def audio_ws(
    websocket : WebSocket,
    session_id : str,
) :
    
    await manager.connect(
        session_id,
        websocket,
    )
    
    try :
        while True :
            audio_chunk = await websocket.receive_bytes()

            try :
                await handle_audio(session_id, audio_chunk)
            except WebSocketDisconnect :
                raise
            except Exception as e :
                # One failed provider call should not end the connection
                logger.error(f"Audio request failed : {str(e)}")
                await manager.send_json(
                    session_id,
                    {
                        "type" : "error",
                        "data" : "Request failed",
                    }
                )
    except (WebSocketDisconnect, KeyError) :
        # KeyError: the client sent text on this binary-only socket
        pass
    finally :
        manager.disconnect(session_id, websocket)
