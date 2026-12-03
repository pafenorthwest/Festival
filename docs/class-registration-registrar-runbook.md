# Class Registration — Staff Registrar Runbook

## 1. Purpose & Access Boundaries

The **Registrar Lookup** screen (`/org/<slug>/festival/<festivalSlug>/registrar/lookup`) lets authorized staff verify a family's class registration status alongside Shopify payment evidence by searching parent email or performer name (minimum 2 characters).

- **Authorized roles:** Designated Registrars (`Registrar` role) and Festival Admins (`Admin` role).
- **Tenant and festival scope:** Searches are strictly scoped to the signed-in user's authorized organization and the selected festival.
- **Strict read-only boundary:** Registrar Lookup cannot mutate registration records or payment state. Separating lookup from mutation ensures registrars can investigate discrepancies safely without risking accidental state changes.
- **Actions requiring separate permissions:**
  - **Festival Admin:** Granting or reversing waitlist offers, withdrawing registrations, cleaning up blocking collaborative drafts, and running **Checkout Recovery**.
  - **Shopify Admin:** Issuing manual refunds or inspecting full payment gateway details.

---

## 2. Reading Festival State vs. Shopify Payment Evidence

Each lookup card displays **Festival registration state** and **Shopify payment evidence** in two separate sections because roster capacity and payment settlement are independent systems: a parent can hold a waitlist spot without paying, complete a payment before Festival finishes recording the registration, or withdraw a paid registration without an automatic refund.

- **Festival registration states:** `draft` (collaborative draft, e.g., Ensemble), `waitlist`, `available_for_registration` (offered spot awaiting checkout), `registered` (confirmed seat), `withdrawn` (read-only history), and `discarded` (abandoned draft). `draft` and `discarded` records appear in lookup when linked to checkout or payment evidence so staff can troubleshoot stuck checkouts or late payments. Direct checkouts that have not yet created a Festival registration appear with no linked registration section.

### Payment Evidence Categories

| Category | Meaning | Typical Next Step |
| --- | --- | --- |
| **No linked order observed** | No Shopify checkout attempt or order is linked to this registration (normal for `waitlist`, `available_for_registration`, or untouched `draft` entries). | None unless the parent claims they already paid (see Procedure 1). |
| **Unresolved checkout** | A Shopify checkout exists without a verified payment timestamp. Shown as `Unresolved checkout (in progress)` or `Unresolved checkout (stale or unverifiable)`. | Distinguish active vs. stale/needs-review checkout (see Procedure 2). |
| **Verified payment awaiting registration** | Shopify payment is verified, but the Festival record is not `registered` (or no registration record is linked yet). | Escalate to Festival Admin immediately (see Procedure 1). |
| **Completed registration** | Registration is `registered` (confirmed in class roster), typically with verified payment evidence. | Confirm details with the parent; no action needed. |
| **Withdrawn history** | Registration is `withdrawn`. If previously paid, payment history is preserved (`Withdrawn (payment history preserved)`). | Use for audit or manual Shopify refund correlation (see Procedure 3). |

### Interpreting Evidence Fields

- **Verification time:** Timestamp when Shopify payment was confirmed (`Not verified` if unpaid or unconfirmed).
- **Order reference (`ORD-...`) and Checkout reference (`CHK-...`, cart reference, or correlation prefix):** Redacted, safe-to-share identifiers for cross-referencing with Festival Admin and Shopify without exposing internal tokens.
- **Paid amount:** Verified amount and currency (e.g., `45.00 USD`), when available.
- **`Stale / Unverifiable` badge:** Appears with an explanatory note when the checkout requires manual review (`needs_review`), expired without verified payment, failed/was rejected, was superseded by a newer attempt, or has a linked order missing a verified payment timestamp.

---

## 3. Procedure 1: Mismatched Records

Use this procedure when payment evidence and Festival registration state disagree, including:

- **Verified payment awaiting registration** (including a direct checkout with no linked Festival registration record).
- **Late payment** verified against a `discarded` draft or `withdrawn` registration.
- **Parent reports paying**, but Registrar Lookup shows `No linked order observed` or `Unresolved checkout`.

### Verification & Escalation Steps

1. **Search by both parent email and performer name** in Registrar Lookup for the correct festival slug to rule out alternate emails, duplicate accounts, or wrong-festival lookups.
2. **Confirm Festival state vs. payment evidence:**
   - If the category is **Verified payment awaiting registration**, or a `discarded`/`withdrawn` record shows a **Verification time**, a real mismatch exists.
   - If the category is **No linked order observed**, ask the parent for their Shopify order confirmation email (order number, email used at checkout, and payment timestamp) before escalating.
3. **Do not promise seat placement or refunds** until Festival Admin resolves the mismatch.
4. **Escalate to Festival Admin** with the following handoff packet:
   - Festival slug, performer name, and class name (if linked).
   - Parent name and email (plus any alternate checkout email reported by the parent).
   - Current Festival registration state and relevant timestamps (`Queued`, `Offered`, `Withdrawn`, `Discarded`).
   - Payment evidence category, `Stale / Unverifiable` note (if present), **Verification time**, **Order reference**, **Checkout reference**, and **Paid amount**.

---

## 4. Procedure 2: Unresolved Checkouts

### Why Actions Are Blocked (Checkout Lock)

While a valid checkout is open or payment is unresolved, Festival enforces a **checkout lock** that blocks:

- Unpaid withdrawal (by parent or admin)
- Waitlist offer reversal (by admin)
- Collaborative draft discard (by parent or admin)

This lock prevents a family from being charged for a spot or draft that was just released or discarded.

### Active vs. Stale / `needs_review` Checkouts

1. **Active in-progress checkout:** Category is **Unresolved checkout**, status reads `Unresolved checkout (in progress)`, and **no `Stale / Unverifiable` badge** is shown.
   - **Action:** Ask the parent whether they still have the Shopify checkout tab open. Wait for them to finish payment or for the checkout window to expire, then re-run Registrar Lookup.
2. **Expired, abandoned, failed, or superseded checkout:** Category is **Unresolved checkout** with the **`Stale / Unverifiable` badge** and a reason such as *Checkout expired without verified payment*, *Checkout failed or was rejected before payment verification*, or *Checkout was superseded by a newer attempt*.
   - **Action:** If the parent is still blocked from withdrawing, discarding a draft, or retrying checkout—or reports a charge on their card—escalate to Festival Admin for **Checkout Recovery** with the **Checkout reference** and **Order reference** (if any).
3. **Manual review required (`needs_review`):** **`Stale / Unverifiable` badge** displays *Checkout requires manual review.*
   - **Action:** Do not wait. Escalate immediately to Festival Admin with the **Checkout reference**, **Order reference** (if present), performer/class details, and parent email so Admin can reconcile it in **Checkout Recovery**.

---

## 5. Procedure 3: Correlating a Manual Shopify Refund

> **Important:** Withdrawing a paid (`registered`) registration in Festival releases class capacity and preserves payment history, but **does not automatically issue a refund in Shopify**. All refunds are processed manually in Shopify Admin.

### Refund Correlation Steps

1. **Locate the withdrawn record** in Registrar Lookup by parent email or performer name.
2. **Verify eligibility details** on the lookup card:
   - Festival state is `Withdrawn` and the `Withdrawn` timestamp is recorded.
   - Payment evidence category is **Withdrawn history** (`Withdrawn (payment history preserved)`).
   - Note the **Order reference** (`ORD-...`), **Verification time**, **Paid amount** (and currency), performer/class name, and parent email.
3. **Locate the order in Shopify Admin** (performed by authorized Shopify staff):
   - Search Shopify Orders by the parent's email or the trailing digits of the **Order reference** (`ORD-...`).
   - Confirm the order timestamp matches **Verification time** and the line-item total matches **Paid amount** and the withdrawn class/performer.
4. **Process the refund manually in Shopify** according to organization refund policy (full or partial, noting any non-refundable fees) and include the Festival slug, performer name, and `Withdrawn` timestamp in the Shopify refund note for auditability.
5. **Confirm completion** with the family once Shopify records the refund.
