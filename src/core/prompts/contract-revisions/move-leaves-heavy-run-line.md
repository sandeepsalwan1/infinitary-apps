# A move takes waiting heavy runs out of the line

The captain approved a plan for long heavy-run line waits; its third part lets a move to another computer end a heavy run that has not started yet.
While a task's move waits for its safe pause, the line on the computer it leaves takes out that task's waiting runs and refuses their claims, so the command holding the move ends; a running run still finishes first.
The move_task description is the one home of this rule for the first mate, and it now says that running commands finish first and a heavy run still waiting in its computer's line leaves it, for its crewmate to run again there.
The crewmate hears it from the wrapper's own refusal, which tells it to end its turn and run the command again once the task continues on the new computer.
The added words cost about 20 tokens of the first mate's fixed context.

Served sentences removed or altered:

1. tool move_task
   - Before: Moves started work to another work computer or this Mac at a safe pause: its crewmate's turn and commands finish first.
   - After: Moves started work to another work computer or this Mac at a safe pause: its crewmate's turn and running commands finish first, and a heavy run still waiting in its computer's line leaves it, for its crewmate to run again there.
   - Mark: kept (says all it did, and adds the waiting heavy run).
