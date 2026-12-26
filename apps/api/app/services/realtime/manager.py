from fastapi import WebSocket
from collections import defaultdict

class ConnectionManager :
    def __init__(self) :
        self.connections : dict[str, WebSocket] = {}
        self.transcripts : dict[str, list[str]] = defaultdict(list)
        
    async def connect(self, session_id : str, websocket : WebSocket) :
        await websocket.accept()
        self.connections[session_id] = websocket
    
    def disconnect(self, session_id : str, websocket : WebSocket) :
        # A client that reconnected already owns this session id.
        if self.connections.get(session_id) is not websocket :
            return

        del self.connections[session_id]
        self.transcripts.pop(session_id, None)
        
    async def send_json(self, session_id : str, data : dict) :
        websocket = self.connections.get(session_id)
        
        if websocket : 
            await websocket.send_json(data)
            
    def append_transcript(self, session_id : str, message : str) :
        self.transcripts[session_id].append(message)
        
    def get_full_transcript(self, session_id : str) -> str :
        return " ".join(self.transcripts[session_id]) 
        
manager = ConnectionManager()