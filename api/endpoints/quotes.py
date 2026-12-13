"""Public flavor-quote endpoint.

Serves a random quote from the announcer pool (the `quotes` table, api/services/quote_service.py: the same
collection the Telegram announcer appends to its posts). Public and read-only, like /health: no
player context is needed.
"""
from fastapi import APIRouter, HTTPException

from api.schemas.quote import QuoteResponse
from api.services.telegram_announce_service import random_quote

router = APIRouter(tags=["quotes"])


@router.get("/quote", response_model=QuoteResponse)
def get_random_quote():
    quote = random_quote()
    if quote is None:
        raise HTTPException(status_code=404, detail="No quotes available")
    return QuoteResponse(quote=quote)
