from pydantic import BaseModel
from typing import Literal, Optional

class AudioChunkMetadata(BaseModel) :
    session_id : str
    chunk_index : int
    mime_type : str
    size : Optional[int] = None

class TranscriptChunk(BaseModel) :
    type : Literal[
        "partial_transcript",
        "final_transcript",
        "error",
    ]
    
    data : str

class AudioSession(BaseModel) :
    session_id : str
    connected : bool = False
    transcript : str = ""