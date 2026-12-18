from datetime import date
from typing import Optional
from pydantic import BaseModel
from fastapi import APIRouter, HTTPException
from app.core.environment import FireflyWriteBlockedError
from app.services.firefly import firefly_client

router = APIRouter(prefix="/workflows", tags=["Quick Workflows & Shortcuts"])

class MealVoucherRequest(BaseModel):
    purchase_date: str = str(date.today())
    destination_account_id: int
    destination_account_name: str
    ticket_account_id: int
    ticket_count: int = 1
    ticket_unit_value: float = 5.16
    card_account_id: int
    total_amount: float
    description: Optional[str] = "Supermarket Shopping"

@router.post("/meal-voucher-split")
async def execute_meal_voucher_split(req: MealVoucherRequest):
    ticket_amount = round(req.ticket_count * req.ticket_unit_value, 2)
    if ticket_amount > req.total_amount:
        ticket_amount = req.total_amount

    try:
        result = await firefly_client.create_meal_voucher_split_transactions(
            date_str=req.purchase_date,
            destination_account_id=req.destination_account_id,
            destination_account_name=req.destination_account_name,
            ticket_account_id=req.ticket_account_id,
            ticket_amount=ticket_amount,
            card_account_id=req.card_account_id,
            total_amount=req.total_amount,
            description=req.description or "Supermarket Shopping"
        )
        return result
    except FireflyWriteBlockedError:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to post transactions to Firefly: {str(e)}")
