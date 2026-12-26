from typing import Optional

from abc import ABC, abstractmethod

class BaseLLMProvider(ABC):

    @abstractmethod
    async def generate_response(
        self,
        prompt: str,
        system_prompt: Optional[str] = None,
        temperature: float = 0.7,
    ) -> str:
        pass