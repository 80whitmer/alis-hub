# GL Account Corrections – Status Report

Prepared 12/04/2026 · Company: Viva · Historical GL re-sync (Sync Historical GL Records)

## Summary

Deposit-account GL codes (Primary Deposit and Undeposited Funds) and one revenue item were
re-pointed to the correct GL accounts as of the dates below. Each migration was submitted in
ALIS and accepted ("GL Account Migration is queued"). Migrations run asynchronously, so final
confirmation is the Account Balances report for each community.

## Completed – November (as of 11/01/2026)

| Community | Payer | Account | Moved from | Moved to |
|---|---|---|---|---|
| Viva Memory Care at Chesapeake | Private | Undeposited Funds | 121003 | 100168 |
| Viva Memory Care at Chesapeake | Private | Primary Deposit | 109500 | 100168 |
| Stafford | Private | Primary Deposit | 109500 | 100101 |
| Stafford | Private | Undeposited Funds | 121003 | 100101 |
| Viva Senior Living at Plymouth | Private | Undeposited Funds | 121003 | 100190 |
| Viva Senior Living at Plymouth | Private | Primary Deposit | 109500 | 100190 |
| Lincoln Manor | Private | Undeposited Funds | 121003 | 100070 |
| Lincoln Manor | Private | Primary Deposit | 109500 | 100070 |
| Lincoln Manor | TennCare | Undeposited Funds | 121003 | 100070 |
| Lincoln Manor | TennCare | Primary Deposit | 109500 | 100070 |
| Wilson Manor | Private | Undeposited Funds | 100230 | 100071 |
| Lincoln Manor | Private | Primary Deposit + Undeposited Funds | 100070 | 100229 (as of 12/01/2026) |
| Franklin Manor | Private | Primary Deposit + Undeposited Funds | 100069 | 100231 (as of 12/01/2026) |
| Wilson Manor | Private | Primary Deposit + Undeposited Funds | 100071 | 100230 (as of 12/01/2026) |
| Wilson Manor | Medicaid | Primary Deposit + Undeposited Funds | 100071 | 100230 (as of 12/01/2026) |
| Viva Memory Care at Chesapeake | Private | Primary Deposit | 09500 (mistyped code) | 100168 |

## Completed – Revenue item (as of 11/01/2026)

| Community | Billing item | Revenue GL | Discount GL |
|---|---|---|---|
| Viva Senior Living at Gainesville | Respite | Unspecified → 310300 | Unspecified → 314000 |

Because the sync date is 11/01, it also covers December activity on this item
(the "Discount – AL – Respite" lines now post to 314000).

## Still to do

Nothing outstanding other than the verification below.

## Notes

- Codes left untouched (not on the correction list): Franklin history also contains 100230, 109500, 121001 (Primary) and 100230, 121003 (Undeposited); Wilson Private history still contains 109500 (Primary) and 121003 (Undeposited). Confirm whether any should be migrated.
- Lincoln TennCare remains on 100070 by design; no December change was needed there.
- The mistyped Chesapeake code "09500" was migrated to 100168 along with the rest.
- Chesapeake's December transactions on the old codes are covered by the 11/01 migration.
- Nothing in ALIS settings was changed by the automation; it only migrates historical GL records
  and refuses to run unless the community's current setting equals the target code.
- Please verify with the Account Balances report for each community/month (the migrations are not reversible).
