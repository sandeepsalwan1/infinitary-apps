The `inf:computer:load` order gains the optional `moving`: the tasks whose move off that computer waits for a safe pause.
A computer with this change takes those tasks' waiting runs out of its line and refuses their claims, telling the crewmate to run the command again once the task continues on the other computer; a running run keeps its place.
A computer without this change ignores the field, so a move off it waits for its waiting runs to start and finish, as before.
A home without this change sends no `moving`, so the computer refuses nothing for a move.
