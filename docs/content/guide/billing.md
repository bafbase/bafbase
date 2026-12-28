+++
title = "Billing with Stripe"
weight = 5
summary = "Subscriptions for users or organizations, with flat, tiered, per-seat and metered prices, and access rules that know the plan."
+++

Stripe has the prices, cards and invoices. BafBase knows who has which plan, and your access rules can ask for it. It works in the standalone binary, without writing any Baf.

- **Plans** are what you sell. Each has features, limits, and one or more ways to pay.
- **Payers** are records of any collection: users who pay for themselves, organizations that pay for their members, or both in the same app.

## Set It Up

1. Create a restricted API key in Stripe that can write customers, checkout sessions, subscriptions, customer portal sessions and meter events. To [make prices](#make-prices) from BafBase, it also needs to write products, prices and meters, and otherwise to read prices.
2. Add a webhook endpoint in Stripe for `https://your-app/api/v1/billing/webhook` with the events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `customer.deleted`, `customer.subscription.*`, `invoice.paid` and `invoice.payment_failed`.
3. Save both keys under **Billing** in the Admin UI, press **New Prices** for each way to pay, and then fill in the features and limits of the plans, and the payers.

Everything is in the settings, so you can also send it to `PATCH /api/v1/admin/settings`:

```json
{
  "billing": {
    "enabled": true,
    "secret_key": "rk_test_...",
    "webhook_secret": "whsec_...",
    "default_plan": "free",
    "plans": [
      { "key": "free", "name": "Free", "features": [], "limits": { "projects": 1, "api_calls": 1000 }, "options": [] },
      {
        "key": "team", "name": "Team", "features": ["export"], "limits": { "projects": 20, "api_calls": -1 }, "trial_days": 14,
        "options": [
          { "key": "monthly", "items": [
            { "price": "price_team_monthly", "kind": "flat" },
            { "price": "price_seat_monthly", "kind": "seats" },
            { "price": "price_api_calls", "kind": "metered" }
          ] },
          { "key": "yearly", "items": [{ "price": "price_team_yearly", "kind": "flat" }] }
        ]
      }
    ],
    "meters": ["api_calls"],
    "payers": [
      { "collection": "users" },
      {
        "collection": "orgs",
        "manage": "owner = @auth.id",
        "member": "members_via_org.user ?= @auth.id",
        "counts": {
          "seats": { "collection": "members", "field": "org" },
          "projects": { "collection": "projects", "field": "org", "filter": "archived = false" }
        },
        "seats": "seats"
      }
    ]
  }
}
```

To get events on your own computer, use the Stripe CLI, and the `whsec_...` that it prints:

```sh
stripe listen --forward-to localhost:8090/api/v1/billing/webhook
```

Test and live keys have separate accounts, so nothing from testing is left when you switch.

### Plans

List plans from the lowest to the highest. `default_plan` is what everyone has who does not pay.

| Kind of price | What is billed |
| --- | --- |
| `flat` | The price, once per period |
| `seats` | The price for each seat |
| `metered` | What you reported with [usage](#metered-usage) |

An option can mix them. Volume and graduated **tiers** are part of the price in Stripe and work with `seats` and `metered`. For "5 seats included", use a graduated price whose first 5 cost nothing.

The flat prices of an option, or else its seats, or else its meters, tell which plan someone has, so they cannot be in two options. To stop selling an option, set `"legacy": true`: those who have it keep it.

`limits` are numbers, `-1` is unlimited, and a limit that is missing counts as 0.

### Make Prices

**New Prices** in the Admin UI makes the products, prices and meters in Stripe, and adds them to a plan as a new option. The same with the API:

```json
POST /api/v1/admin/billing/prices
{
  "plan": "team", "name": "Team", "option": "monthly", "currency": "usd", "interval": "month",
  "prices": [
    { "kind": "flat", "amount": "29" },
    { "kind": "seats", "tiers_mode": "graduated", "tiers": [{ "up_to": 5, "amount": "0" }, { "amount": "8" }] },
    { "kind": "metered", "meter": "api_calls", "amount": "0.002" }
  ]
}
```

Amounts are in whole units, so `"29"` is $29. `name` is for a plan that does not exist yet. A new plan goes to the end of the list, as the highest, and has no features or limits at first. Options of the same plan share their products, and their names are what people see on invoices. You can change those in Stripe.

- **To change an amount**, make a new option, and set `"legacy": true` on the old one. Prices in Stripe cannot change.
- Currencies with three decimals, such as KWD, are not supported here.

You can also make prices in Stripe and put their ids into the plans. Then **Check Prices** tells you whether they fit. Meters need event names with only `a-z`, `0-9` and `_`, a sum as their formula, and Stripe's default keys, `stripe_customer_id` and `value`.

### Go Live

Nothing from Stripe's test mode exists in live mode. **Go Live** in the Admin UI makes the prices of your plans again in live mode, and then switches the key, the webhook secret and all price ids at once. Before that, it lists what it will make.

1. Add a webhook endpoint in live mode, with the same URL and events as in test mode. It has a secret of its own.
2. Press **Go Live**, check the list, and enter the live API key and that secret. A restricted key needs the same permissions as in test mode, including those to [make prices](#make-prices).
3. Remove the endpoint in test mode, whose events are refused from now on.

Plans, features, limits and payers stay. Legacy options are removed, since only test customers have them. Test subscriptions stop counting, so everyone starts with the default plan. If anything fails, the new prices are archived and billing stays in test mode.

Prices that you made in Stripe are copied too, with their tiers, tax behavior, lookup keys and metadata, and the texts and images of their products. If a price has something that cannot be copied, such as several currencies, you are told which one, and nothing is made.

There is no way back to test mode. To test after that, run another BafBase with a test key.

The same with the API: `POST /api/v1/admin/billing/live/preview` for the list, and `POST /api/v1/admin/billing/live` with `secret_key` and `webhook_secret`.

### Payers

| Setting | Meaning |
| --- | --- |
| `manage` | Rule on the payer: who can subscribe, change plans and open the portal. For auth collections, the record itself if you leave it out |
| `member` | Rule on the payer: who else has its plan and sees its status |
| `counts` | Records that belong to a payer, for limits and seats. `field` is the relation to the payer |
| `seats` | The count that says how many seats are in use |
| `seats_mode` | `auto` (default) bills the seats in use, and follows when members come and go. `fixed` lets the payer choose how many to buy |

**Fields that rules depend on have to be safe.** If any member can change `owner`, or anyone can create a record in `members`, then they can also manage the billing or use the plan. Restrict those with the rules of `orgs` and `members`.

## Subscribe, Change, Cancel

| Method | Path | Body |
| --- | --- | --- |
| `GET` | `/api/v1/billing/plans` | |
| `GET` | `/api/v1/billing/{col}/{id}` | |
| `POST` | `/api/v1/billing/{col}/{id}/checkout` | `plan`, `option`, `seats` (only if fixed), `success_url`, `cancel_url` |
| `POST` | `/api/v1/billing/{col}/{id}/change` | `plan`, `option`, `seats` (only if fixed) |
| `POST` | `/api/v1/billing/{col}/{id}/portal` | `return_url` |
| `POST` | `/api/v1/billing/{col}/{id}/sync` | |

```js
const { url } = await post(`/api/v1/billing/orgs/${org.id}/checkout`, {
  plan: 'team', option: 'monthly', success_url: '/billing?done=1', cancel_url: '/billing',
});
location.href = url;
```

`checkout` and `portal` return a page of Stripe. In the portal, people change their card, get invoices and cancel. In its settings in Stripe, turn off switching plans, since your app does that with `change`. Return URLs have to be in this app, or an origin that CORS allows by name.

When someone comes back from the checkout, the event from Stripe may not be there yet. Call `sync` on that page, which asks Stripe right away. During development, that is enough to work without webhooks.

`change` moves the subscription to other prices and settles the difference as `proration` says: `create_prorations` with the next invoice, `always_invoice` right away, or `none`. If the card is refused, the plan stays as it is and the answer has status 402.

The status has what a page needs to show:

```json
{
  "plan": "team", "option": "monthly", "active": true, "status": "active",
  "features": ["export"], "limits": { "projects": 20, "api_calls": -1 },
  "used": { "projects": 4, "seats": 3, "api_calls": 1200 },
  "seats": 3, "period_end": "2027-01-28T10:00:00Z", "cancel_at": "", "can_manage": true
}
```

A payer keeps its plan while Stripe tries a failed payment again (`past_due`), unless you set `block_past_due`. Records with a subscription cannot be deleted, and neither can those that would take them along, such as the owner of an organization. Cancel first, or Stripe would go on charging. If someone still pays in a checkout page that was open when its record was deleted, the server log says so, and you have to cancel that in Stripe.

## Plans in Access Rules

**For records of a payer**, use `_billing` after the relation to it, or first in the rules of the payer collection:

```text
org._billing.plan = 'team'
org._billing.features ?= 'export'
org._billing.used.projects <= org._billing.limits.projects
```

The last one is for a `create` rule. The new record already counts, and it holds for requests at the same time and in batches too.

| Path | Meaning |
| --- | --- |
| `plan`, `option`, `status` | The plan is the default plan for those who do not pay |
| `active` | Whether the plan is paid for, or in its trial |
| `features` | With `?=`, `!=` or `'export' in ...` |
| `limits.x` | The limit of the plan |
| `used.x` | A count, or the usage of a meter in this period. Without a subscription, a period is a month in UTC |
| `seats` | Seats that are paid for |
| `trial_end`, `period_start`, `period_end`, `cancel_at` | Times |

**For what belongs to no payer**, such as articles for subscribers, ask for what the caller has through any payer that has them as a member:

```text
@billing.features ?= 'export'
plan = '' || plan in @billing.plans
```

Do not use `@billing` for records of an organization. Someone in two organizations could then use the plan of one in the other.

Clients cannot filter by `_billing`, because that would tell them who pays. Channel rules cannot use either.

## Metered Usage

Report usage from your server, with an API key that has the scope `_billing` and the action `usage`:

```sh
curl -X POST https://your-app/api/v1/billing/orgs/$ORG/usage \
  -H "Authorization: Bearer bb_..." \
  -d '{"meter": "api_calls", "quantity": 25, "key": "job-8731"}'
```

The same `key` counts only once for a payer and meter, so it is safe to try again. Usage is stored first, added up for each completed hour, and sent once the hour ends, so problems at Stripe lose nothing. Usage from before the subscription counts for limits, but is not billed. What Stripe refuses is listed in the Admin UI.

If you bill for usage, start BafBase with `--full-sync`. Without it, a power loss can take the last usage with it. See [Durability](../library-and-deploy/#durability).

The API key can also have the actions `view` and `manage`, for servers that show or change plans.

## In a Baf Program

```baf
app.on_billing_change((before bafbase.BillingAccount, after bafbase.BillingAccount) void => {
	if before.plan == "" && after.plan != "" {
		// welcome
	}
})

// In the same transaction as the work: both happen, or neither.
try app.run_in_tx(tx => {
	_ = try tx.create_record("renders", input, auth)
	_ = try tx.record_usage("orgs", org_id, "api_calls", 1, "")
	return nil
})
```

There are also `app.billing_status`, `start_checkout`, `change_subscription`, `open_billing_portal` and `record_usage`. In the standalone binary, outbound webhooks for the collection `_billing` tell you about changes.

Do not call Stripe or other servers in `on_before_*` hooks or in `run_in_tx`: nobody else can write until they answer.

## How It Stays Right

Events from Stripe can come late, twice or in the wrong order. BafBase takes nothing from them but the customer, and reads the subscription from Stripe. It also reads all live subscriptions once a day, and every account after a backup was restored, and compares seats every hour.
