from pydantic import BaseModel
from typing import Literal, Optional

class StreamQueryRequest(BaseModel) :
    query : str
    session_id : Optional[str] = None

class StreamChunkResponse(BaseModel) :
    type : Literal[
        "response_chunk",
        "response_end",
        "partial_transcript",
        "final_transcript",
        "error",
    ]
    
    data : str