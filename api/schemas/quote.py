"""Pydantic schema for the public flavor-quote endpoint."""
from pydantic import BaseModel


class QuoteResponse(BaseModel):
    """One random flavor quote from the announcer pool."""
    quote: str
