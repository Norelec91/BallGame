from pydantic import BaseModel


class InventoryItemResponse(BaseModel):
    item_id: int
    name: str
    type: str
    quantity: int
    usable: bool = False

    class Config:
        from_attributes = True
