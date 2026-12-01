A task's `computerMove` gains the optional `cancelling`: its move was cancelled and the computer it stays on has not confirmed the cancel yet, so messages to it wait.
A view without this change reads that task as still waiting to move, until the computer confirms the cancel and the field goes.
