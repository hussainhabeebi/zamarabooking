import { sql } from "drizzle-orm";
import { NOW, type Db } from "@zamrabooking/db";
import { HTTPException } from "hono/http-exception";
// Both operations update the SAME booking row with one conditional UPDATE each.
// D1 (SQLite) runs writes one at a time, and each statement re-checks its own
// predicates, so only one of two competing writers can win. No KV/distributed mutex.
//
// SQLite's ->> returns JSON true/false as 1/0, so "not frozen" means NULL, 0 or 'false'.
const NOT_FROZEN = sql`COALESCE(flight_data->>'paymentPriceFrozen', 0) IN (0, 'false')`;

export async function freezeBookingPrice(db:Db, tenantId:string, booking:{id:string;totalAmount:string;currency:string;flightData:unknown}) {
 const owner=crypto.randomUUID();
 const rows=await db.all(sql`UPDATE bookings SET flight_data=json_set(flight_data,'$.paymentPriceFrozen',json('true'),'$.paymentFreezeId',${owner})
 WHERE id=${booking.id} AND tenant_id=${tenantId} AND status IN ('HELD','PAYMENT_PENDING')
 AND (held_until IS NULL OR held_until > ${NOW})
 AND ${NOT_FROZEN}
 AND total_amount=CAST(${booking.totalAmount} AS NUMERIC) AND currency=${booking.currency}
 AND json(flight_data)=json(${JSON.stringify(booking.flightData)}) RETURNING id`);
 if(!rows.length)throw new HTTPException(409,{message:'Booking changed. Refresh checkout before paying.'});
 return owner;
 // Unknown outcomes remain frozen: a provider order may exist.
}
export async function applyBookingBaggage(db:Db,tenantId:string,booking:{id:string;totalAmount:string;currency:string;flightData:unknown},next:{total:string;baseFare:string;flightData:unknown;expiresAt:string}) {
 const rows=await db.all(sql`UPDATE bookings SET total_amount=CAST(${next.total} AS NUMERIC),base_fare=CAST(${next.baseFare} AS NUMERIC),
 flight_data=json(${JSON.stringify(next.flightData)}),updated_at=${NOW}
 WHERE id=${booking.id} AND tenant_id=${tenantId} AND status='PAYMENT_PENDING' AND currency='INR'
 AND ${NOW} < ${new Date(next.expiresAt).toISOString()}
 AND total_amount=CAST(${booking.totalAmount} AS NUMERIC) AND json(flight_data)=json(${JSON.stringify(booking.flightData)})
 AND ${NOT_FROZEN}
 AND CAST(flight_data->>'checkoutPriceProtocol' AS TEXT)='1'
 AND NOT EXISTS(SELECT 1 FROM payments WHERE booking_id=${booking.id}) RETURNING id`);
 if(!rows.length)throw new HTTPException(409,{message:'Payment started or booking changed. Refresh checkout; baggage was not applied.'});
}

// Only for a confirmed no-debit wallet rejection after its pending ledger slot
// has been removed. Never use after a gateway request or an ambiguous exception.
export async function releaseRejectedWalletPrice(db:Db,tenantId:string,id:string,owner:string) {
 await db.run(sql`UPDATE bookings SET flight_data=json_set(json_remove(flight_data,'$.paymentFreezeId'),'$.paymentPriceFrozen',json('false'))
 WHERE id=${id} AND tenant_id=${tenantId} AND flight_data->>'paymentFreezeId'=${owner}
 AND NOT EXISTS(SELECT 1 FROM payments WHERE booking_id=${id})`);
}
