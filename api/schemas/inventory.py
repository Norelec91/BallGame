from typing import Optional

from pydantic import BaseModel


class InventoryItemResponse(BaseModel):
    item_id: int            # catalog id (the type)
    id: Optional[int] = None  # Item (hold instance) id — used to equip a specific instance
    name: str
    type: str
    quantity: int
    usable: bool = False
    ship_slot: Optional[str] = None
    stored_energy: int = 0

    class Config:
        from_attributes = True
