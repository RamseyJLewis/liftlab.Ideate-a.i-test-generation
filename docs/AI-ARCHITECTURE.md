# LiftHarrier AI architecture
Status: **Proposed. Mock only.** No provider is connected, no key exists and no network call is made. Nothing here is deployed.

## Founder Mode and access direction (December 25, 2026)

Increment: the mock request service and provider gateway require a trusted product-local authorization callback, with named capability `liftharrier.ai-drafts`. Missing configuration fails startup, anything but explicit true denies, store failures deny, the authenticated principal is bound to checks, and checks repeat after quota/body work and after budget reservation before the final stop permit. If permission is lost before dispatch, unused reservations settle to zero; failed settlement trips the existing stop. The callback is not production authentication or durable entitlements and cannot by itself make authorization and dispatch atomic across processes. A durable, identity-bound grant store and revocation/dispatch ordering proof remain mandatory before live calls. The paid provider guard remains unconditional.

The public tool stays template-based and account-free. Invited users can only run AI with an active individually approved feature grant, current verified server-side identity, approved input, per-user/global quota and atomic hard spend reservation. Ramsey's separately provisioned Founder role permits enabled capabilities and audited configuration, not a bypass of the same provider, validation, scope, budget or stop checks. No admin grants to invitees.

Continue toward production-quality providers and persistence, not a permanent mock. Implement a versioned provider adapter and prompt contract behind a default-off activation flag with no bundled keys or public endpoint; deterministic mock transport and contract tests are mandatory before independent review. Evaluate output quality, adversarial inputs, structure, token/time bounds and human usefulness. Reconcile actual cost to a durable reservation ledger, enforce configurable limits within approved ceilings, stop on unknown cost or unavailable policy/store, and re-check access immediately before dispatch. Record minimal cost metadata without raw user inputs. No paid provider call or production deployment is authorized by the direction.

```mermaid
flowchart LR
  A[Approved brief<br/>fixed choices only] --> B[Request boundary<br/>identity, size, quota, time]
  B --> C[Gateway<br/>emergency stop, budget]
  C --> D[Fixed prompt]
  D --> E[Provider adapter<br/>mock only]
  E --> F[Output checks<br/>size, JSON, proposal rules]
  F --> G[Trusted assembly<br/>metrics, evidence, order]
  G --> H[Draft for human review]
```

## Parts
| File | Job | In-memory today, needed for production |
|---|---|---|
| `server/ideate-service.ts` | Checks identity, size, quota, concurrency and time | Real authentication and a host with its own limits |
| `server/ai/contract.ts` | Provider interface with fixed error codes | A reviewed adapter for each provider |
| `server/ai/prompt.ts` | Builds the prompt from fixed strings | Prompt review and a new version for each change |
| `server/ai/quota.ts` | Sliding 60-second request limits | A store shared by all instances |
| `server/ai/budget.ts` | Reserves and settles cost in micro-dollars | An atomic shared ledger |
| `server/ai/stop.ts` | Records an automatic stop | A shared stop flag |
| `server/ai/gateway.ts` | Runs one call and checks the output | An approved provider |
| `server/ai/sqlite-limits.ts` | Quota, budget and automatic stop in one file | Enough for one machine only |
| `scripts/ai-limits.mjs` | Shows spending, stops calls and clears a stop | Needs sign-in and roles if it becomes a page |

## Cost controls
1. The worst case is reserved first: every input byte counted as a token, a fixed allowance, and the maximum output. The call is refused if it would pass the call, person, day or month limit.
2. Reported usage replaces the reservation. If a call fails, times out or reports invalid usage, the full reservation stays charged.
3. There is one attempt per request and no automatic retry.
4. The emergency stop, the automatic stop and cancellation are checked before the reservation and again right before the call. Only the exact value `true` allows a call. The second check ends with a one-time permit, described below. If it stops the call, no call is made and the reservation is released.
5. If usage passes the estimate, or a cost cannot be recorded, the gateway trips the automatic stop. With the SQLite file, the stop survives a restart and applies to every process on the machine. A person clears it after finding the cause. If the stop cannot be saved, that gateway stays stopped and tries to save it again at the next request.
6. The gateway compares the clock with one that nobody can set. If the clock runs more than 5 minutes ahead of real time, the gateway stops, because a later date would open a new budget early.

These are application controls. A bug or a second instance could still overspend, so a real provider also needs a hard limit in the provider account where one is offered.

## Durable limits
`openSqliteLimits` keeps the quota, budget and automatic stop in one file, using Node's built-in SQLite. It is not connected to anything yet.

- Reading and reserving happen in one write transaction, so several processes cannot spend the same budget.
- If a process dies during a call, its reservation stays charged in full.
- A locked or failing file refuses the request. The wait for a lock is at most 250 ms. Only opening the file may wait up to 5 seconds, while another process creates it.
- The file holds caller IDs, times and amounts, never a brief, prompt or output.

**Spending record.** A reservation keeps its day, month and amount for good, and a database trigger rejects changes. The actual cost is written once. If it arrives after the month ends, it counts in the month of the reservation. An unknown reservation or a second, different cost is an error that stops the gateway, so no correction is lost silently. A provider may bill a call that crosses midnight in the next period, so compare the record with the provider's bill.

**Retention.** The 13 newest months with spending are kept. Older ones are deleted when the first request of a new day arrives. Counting months instead of elapsed time means that one wrong clock reading removes at most one month. A permitted call without a recorded cost is never deleted, however old, until its cost is settled or reconciled. A trigger enforces this. Request times are deleted after 60 seconds, at the next request.

**Clock.** Days only move forward. If the clock moves back to an earlier day, new calls are refused until it catches up. A forward jump is noticed while a gateway runs, but not if it happens while no gateway is running. After such a jump, the later budget opens early and calls are then refused until the real date catches up.

**File safety.** The file, its `-wal`, `-shm` and `-journal` side files and every folder above it are checked when the file is opened. The file must be a regular file with one name, owned by this account and closed to everyone else (mode 0600). Its folder must belong to this account, and others must not be able to replace any folder above it. Links, other file contents and platforms without file owners are refused. An unsafe file is not repaired, because its contents may already have been changed. Anyone with this account or administrator rights can still change the file.

**Stopping several processes.** Before each call, the gateway asks the stop switch for a permit. Permits and stops need the same write lock, so they happen in one order for every process. Once `trip` returns, no process gets a new permit. A call that was permitted earlier may still go out, and a process that was paused right after its permit may send it late. The stop cannot recall these calls. The `permitted` column shows which calls they could be. The `isEnabled` setting has no such order between processes, so an operator who needs to stop all of them should trip the shared stop.

**Operator command.** `scripts/ai-limits.mjs` works on one existing limits file and contacts nothing. Run it on the server, with the account that owns the file.

| Command | Effect |
|---|---|
| `status <file>` | Shows spending for the current UTC day and month, every reason for the current stop, calls with unknown cost, and the last 20 events |
| `stop <file>` | Stops every process that uses the file. It waits up to 5 seconds if the file is busy, and reports failure if it could not stop |
| `reconcile <file> <call> <dollars> "<note>"` | Records the cost of one lost call from the provider's bill. Works only while stopped |
| `clear <file> <number> <REASONS> "<note>"` | Allows calls again. Needs the number of the newest stop, every reason, and a one-line note of what was found and fixed |

- **Every stop counts.** Each stop gets a new number, also when calls are already stopped or the reason is the same. An old number cannot clear a newer stop. The number alone does not show that a person read every reason, so they also have to name each one.
- **Unknown costs block clearing.** A permitted call without a recorded cost is still running or lost. Reconcile it, or add `--accept-unknown-costs` with the exact number of such calls. Accepted calls stay charged in full, still count against the budget and still appear in `status`. If a different cost arrives after reconciling, the gateway stops again.
- **A reconciled cost is a person's word.** It replaces the estimate, so a lower cost frees budget in the period of that call. Use it only when the provider's bill shows that one call. If the bill shows only a total, accept the unknown cost instead. LiftHarrier cannot check the bill. The history keeps the call, its date, the estimate and the new cost for good, so somebody else can check it later.
- **After clearing.** A gateway that stopped itself stays stopped until it is restarted. Other gateways continue.
- **History.** Triggers prevent changes to these events. The gateway can stop but has no function to clear or reconcile. The note is not proof of who wrote it, and keys or personal data do not belong in it.
- **Broken file.** Use the `isEnabled` setting or end the processes.

It works on one machine with a local disk, not on a network drive or across servers. AWS functions would need a store such as DynamoDB. The permit is synchronous today, so that also needs a small interface change and a new check after the wait. The first tests in `tests/limit-stores.test.mjs` define what any store must do. Node marks its SQLite module as experimental in some versions, so check its status before production use.

## Enabling a provider later
`createGateway` rejects every provider whose kind is not `mock`, and there is no setting that changes this. Enabling one takes a reviewed code change plus all of these:
- Ramsey approves the provider, model, data terms and monthly budget.
- Authentication, the shared quota, the shared ledger and the stop flag are built and tested.
- The adapter passes the cases in `tests/ai-gateway.test.mjs`, disables SDK retries, honors cancellation and keeps its key on the server.
- The byte-based token estimate is confirmed for that provider, including hidden or reasoning tokens that are billed as output.
- Practitioners score ideas from that model with the evaluation worksheet.

## Known limits
- The in-memory quota and ledger are for development. They reset on restart, are not shared between instances and are not production cost controls. The SQLite file fixes this for one machine only.
- A stop that arrives after a call was permitted does not recall it. That call stays charged.
- A call that ignores cancellation holds its slot until it ends. Synchronous code cannot be interrupted without a separate worker.
- Mock prices are invented to test arithmetic. They are not vendor prices.
- A provider that wrongly marks itself `mock` would pass the check, so adapters need code review.
