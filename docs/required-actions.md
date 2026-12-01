# Required captain actions

A code merge finishes the code task, not a captain-only contribution.
Declare only a part the captain alone can give, following the fleet-work principle in `docs/principles.md`.
Work the fleet can carry out after the merge is an after-merge step on the change's story instead, not a required captain action ("After-merge steps", `docs/task-graph.md`).
A newly authored merge card declares `required_actions`, including `[]` when there are none.
Old saved cards without the declaration remain historical unknowns.
The declaration is display-only: it grants no execution permission.

## Before merging

The host draws “After merging, you need to…” at the top of the merge card's body, inside its scroller, so it scrolls away as the captain reads on (design skill `components/cards/ResponseCard.prompt.md`); its lead takes the warning color.
Each action names its imperative, target and consequence of waiting, every one written out; none is folded or truncated.
The crew's after-merge steps follow in the same strip ("After-merge steps", `docs/task-graph.md`).
The phone draws the same strip at the top of the card's body (`docs/ios.md`).
The source task keeps the declaration and offered version before the merge.
A captain click carries the declaration from the version the captain actually chose, including when a newer revision is not yet shown.

## Durable ownership

`TaskService` owns each action as an on-request `operation` with `delivery.captainAction` and a captain gate.
This operation is not a card-only row, a crewmate or a child that holds the code task's close.
The successful `merged` or `landed` close creates it in the same transaction, with a source/offer/action receipt that prevents duplicate activation.
Local merges, direct changes, automatic merges and recognition of an outside merge share that close.
A merge the app makes whose task continues creates it at the merge too, and the crewmate's merge-continued wake names each action's task, so the crewmate asks the captain for none of them again.
Refused or unknown merges leave declarations pending; discard creates no actionable obligation.
The first mate can declare immediately required actions on an attached or standalone card using the same primitive.

Action IDs are explicit; only an explicit `sharedId` consolidates outstanding requirements.
A shared action retains every source requirement and unions its prerequisites.
A requirement added after completion creates a new operation, never inherits the old confirmation.
A changed outstanding requirement or code version changes its generation and invalidates the previous confirmation button.
An otherwise revised offer with identical requirements preserves its deferred state without another card.
Prerequisites use existing blocks links; dropped prerequisites never clear a wait.
A card may leave `prerequisites` out of a step that has none, as a plan's step before any of its tasks exist; the app reads it as an empty list (`declaredRequiredActionsSchema`).
The blocked action stays visible in its record, but its card appears only when prerequisites finish successfully.

## A plan's steps

A plan can hold a step only the captain can do, such as a purchase, a new account or a request in their name (INF-7250, finding 3).
A plan card declares such steps in `required_actions`, the same shape a merge card uses, and only the steps the captain alone can give: the plan's author names each one, and the app never judges whose a step is.
The crewmate's card on an answer task keeps the declaration on the plan as its `requiredActionOffer` and starts nothing (`keepPlanSteps`); a revision of that card replaces the declaration with its own, and one that declares none takes the steps back, so the first mate starts only what the approved card showed.
The card's strip leads them with "Steps only you can do", on the phone too, since no merge comes first; a card with a merge button, or the risk chart a merge card keeps once its buttons go, leads them with the merge's words (`stepsWaitForMerge`).
On a plan card that declares parts, the host draws them in the body instead, right after when each part and step starts (`planStepsPanel`), and the Mac's and the phone's strip leave them out for a body that holds them (`planStepsInBody`, `PhoneCard.captainSteps`).
A desktop view or a phone whose hello does not list the `plan-steps-in-body` change draws its own strip whatever the body holds, so the home sends it the body without that panel, in the card list and in a shown or past card (`legacyCardSnapshot`, `pastCardFor`, `withoutPlanStepsPanel`).
A plan card that ended on the stack asks for nothing, so its body drops the panel too (`endedView`), while the saved card keeps it.

Whether the captain's choice approved the plan is the first mate's reading (`docs/orchestrator-contract.md`), so its `update_task start_plan` on the plan's key starts them, with the plan's parts, in one write (`docs/task-graph.md`, "An approved plan's chain"), activating the kept declaration as `activateRequiredActions` does a merged one.
Each step becomes its own `operation` task with its own card, as a merge's required action does; a second call answers the same tasks and files nothing new, and a `sharedId` the first mate's own required action names joins the same task, so a step never goes up twice.
A step's prerequisites may name the plan's parts, which the same write files first, and each part that needs a step is linked as blocked by the step's task, so neither waits on a link the first mate makes by hand.
A step's card goes up only once the first mate's turn that started it has ended (`holdStepsForTurn`), and every task blocking it is done (`captainActionReady`); a card already shown when a later link arrives comes back down until that work is done (`holdRequiredAction`), and activating the step again drops only a prerequisite the replaced declaration named, never a link made since.
A plan saved for later starts its steps only when the captain starts its saved build, with the first mate's `start_plan` (`docs/task-graph.md`, "An approved plan's chain"), and an abandoned one never does; only a plan, an answer task, takes the call, and a change's required actions still wait for its merge.

A step's card names the open work that waits on it, one catalog line each (`cardRequiredActionWaits`), and the gate sweep redraws the shown card's body when that work changes, since the pieces are filed after the step's card went up.
Work that waits only on a step reads as waiting on the captain, as work they stopped does (`waitsOnStopped`, `docs/report-sort.md`), so the first mate is not woken to start it.

## Confirmation and deferral

`CardService` presents the first confirmation card and records its presented generation in one transaction.
Its host button records manual completion of that generation in the closing interaction's transaction.
A submitted stale or remounted offer refuses confirmation, a step's Decline or consequential merging before anything closes.
Manual results read “Confirmed by you”.
Instructions are inert text; a confirmation runs nothing.
Not now, the close control, navigation, replies and opening Devices do not complete the action.
Deferred actions stay under Waiting on you in Tasks, with Show the card on the record.
Words typed in the card's field with Not now, the completion button or Open Devices reach the first mate in one card-choice wake marked carried out.
The card marks none of its actions as its way to say no, so it carries the app's Decline (`docs/card-authoring.md`).
Decline is the captain's no: in the closing interaction's transaction it drops the task as cancelled, with the captain as its actor, marking the action cancelled, and closes the card.
The first mate hears it once, in the card-choice wake with `DECLINE_WORDS`, the typed words and any pictures, and the required actions still waiting on the dropped one, which stay blocked.
The existing card-button command and Tab/Enter reach the controls; reopening is a typed `show-card` task operation available to paired views too.
The record survives restart without a worker, repeated cards or a new reminder scheduler.
It failed is an ordinary action button beside the completion button, with the same action keys and submission as every other choice.
The captain can paste output into the card's field, then choose It failed to send the failure and those words together.
The choice closes its offer without completing the operation; the host offers the outstanding action again on the same card and delivers the failure to the first mate through its thread, which only It failed does.
The first mate arranges repair through the crew and answers with repair status there.
Chat still sends a reply without choosing an action.
While the thread awaits the first mate's answer, manual confirmation is paused; the action stays outstanding and Not now remains available.
The first mate uses `emit_card` with the same id, `task_id` and `reply` for help or status; the host writes only the thread line, keeping the app-owned instructions and confirmation controls intact.
An answer does not complete the action or run the captain's instructions.
When the captain asks to take a step card down, or another task does its work, the first mate uses `update_task` with `drop` and a reason.
With `replaced_by`, the step closes as dropped and superseded, its action is cancelled, its card comes down, and live waits move to the replacement.
Without a replacement, a drop cancels the step without completing it or releasing its dependents.
`settle_task` done cannot confirm a required action, even on the captain’s words.
`update_task correct_required_action` reopens a mistaken confirmation while preserving its history; it does not reverse work already continued.
Ordinary crewmate continuation tasks remain separate.

## Correcting the words

A required action's words can be wrong: DOP-217 named a remover the captain could not find, and the crewmate that knew the right path had no way to say it on the card.
The captain approved that the words stay correctable, with who corrected them and why (INF-2214, built by INF-2225).

The first mate corrects them with `update_task revise_required_action`, a crewmate with its own `revise_required_action` output, and both go through `CardService.reviseRequiredAction` to `TaskService.delivery.reviseRequiredAction`.
The writer names the requirement by its source task and action id, the generation it read, only the fields it changes, a reason, a stable operation id, and `same_action` true, declaring it is still the same intended action.
Only the title, consequence, instructions and criterion change, and only on that requirement.
Its target, ids, source filing, prerequisites and completion mode stay, as do the other requirements of a shared action, its state (blocked, ready or deferred) and its card's thread.
A different action is a cancellation and a new declaration instead.

A real change moves the generation by one, so a confirmation offered for the older words no longer completes the action.
The words already say what they said, and the generation stays.
The correction is kept on its requirement, with the words it replaced, who made it, when, why and the generation it made, and a task timeline line names it.
The same operation id answers its earlier correction again and writes nothing new.
A stale generation, a different action, an unknown requirement, words that do not fit a required action, and a completed, checked or cancelled action are refused, and nothing is written.

A card on the stack shows the new words and generation at once, with a host line in its thread naming who corrected it.
Under each requirement the card says where it came from and every correction in its small print: "Filed from …", then "Corrected by …: why".
The writer verifies the right words itself on the target first, and never asks the captain to find them.
`correct_required_action` stays separate: it reopens a mistaken confirmation, while a correction of the words reopens nothing.

## Observed completion

The supported observation is `device-version`: stable device ID, minimum app version and work compatibility.
The observer consumes only a fresh authenticated connection hello through `WorkDevices.onVersion`, never cached Settings data or an Update click.
Every requirement must match that device and version, the connection must take work, and prerequisites must already be satisfied.
Unreachable, incompatible or stale facts leave the action unconfirmed.
Observed results read “Checked by your first mate”.
There is no arbitrary remote check or command runner.
